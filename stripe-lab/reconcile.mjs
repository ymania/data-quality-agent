import {readFileSync,writeFileSync} from 'node:fs'
import {createHash} from 'node:crypto'
import assert from 'node:assert/strict'

const demo={merchant:'demo',currency:'USD',cutoff:'2026-12-04',complete:true,
 // id, amount cents, automatic, reconciliation_status, status, expected local date
 payouts:['A','B','C','D'].map(id=>[id,8700,true,'completed','paid',id==='C'?'2026-12-07':'2026-12-03']),
 // transaction id, payout id, signed net cents
 ledger:[['t1','A',9700],['t2','A',-1000],['t3','B',8700],['t4','C',8700],['t5','D',8800]],
 // posted bank line id, verified payout id or null, signed cents
 bank:[['b1','A',8700],['b2','B',8500],['b3','D',8700],['b4',null,200]]}

const date=x=>typeof x==='string'&&/^\d{4}-\d\d-\d\d$/.test(x)&&new Date(x).toISOString().slice(0,10)===x
const id=x=>typeof x==='string'&&/^[A-Za-z0-9_-]{1,128}$/.test(x)
function reconcile(d){
 assert(d.complete===true&&date(d.cutoff)&&id(d.merchant)&&d.currency==='USD','检查快照完整性、日期、商户和币种')
 const groups=new Map(),unlinked=[]
 function rows(key,n,fn){
  assert(Array.isArray(d[key]),key)
  const seen=new Set()
  for(const row of d[key]){
   assert(Array.isArray(row)&&row.length===n&&id(row[0])&&!seen.has(row[0]),key+' 字段或重复ID')
   seen.add(row[0]);fn(...row)
  }
 }
 rows('payouts',6,(k,p,auto,ready,state,due)=>{
  assert(Number.isSafeInteger(p)&&p>0&&typeof auto==='boolean'&&date(due))
  assert(['completed','in_progress','not_applicable'].includes(ready)&&['pending','in_transit','paid','failed','canceled'].includes(state))
  groups.set(k,{k,p,auto,ready,state,due,ledger:[],bank:[]})
 })
 assert(groups.size,'空批次，先检查导出范围')
 for(const key of ['ledger','bank'])rows(key,3,(ref,k,v)=>{
  assert(Number.isSafeInteger(v),'金额必须是整数美分')
  if(key==='bank'&&k===null){unlinked.push({ref,v,owner:'资金组核实来源'});return}
  assert(groups.has(k),'未知批次，请核对范围')
  groups.get(k)[key].push([ref,v])
 })
 const sum=a=>a.reduce((s,[,v])=>s+BigInt(v),0n)
 const results=[...groups.values()].map(g=>{
  const {k,p,auto,ready,state,due,ledger,bank}=g,issues=[]
  const L=auto&&ready==='completed'&&ledger.length?String(sum(ledger)-BigInt(p)):null
  const B=bank.length?String(sum(bank)-BigInt(p)):null
  if(!auto||ready==='not_applicable')issues.push('MANUAL')
  else if(ready!=='completed')issues.push('WAIT_REPORT')
  else if(L!=='0')issues.push('LEDGER')
  if(['failed','canceled'].includes(state))issues.push('STOP')
  else {
   if(state!=='paid')issues.push('CHECK_STATUS')
   if(!bank.length)issues.push(due<d.cutoff?'TRACE':'WAIT_BANK')
  }
  if(bank.length>1)issues.push('MULTIPLE')
  if(B!==null&&B!=='0')issues.push('BANK')
  return {...g,ledgerMinusPayout:L,bankMinusPayout:B,issues:issues.length?issues:['MATCH']}
 })
 return {version:1,merchant:d.merchant,currency:d.currency,cutoff:d.cutoff,results,unlinked}
}
function test(){
 const run=f=>{let d=structuredClone(demo);f(d);return reconcile(d)}
 const r=reconcile(demo)
 assert.deepEqual(r.results.map(x=>x.issues),[['MATCH'],['BANK'],['WAIT_BANK'],['LEDGER']])
 assert.equal(r.unlinked.length,1)
 assert.equal(r.results[1].bankMinusPayout,'-200')
 for(const f of [d=>d.bank.push(d.bank[0]),d=>d.complete=false,d=>d.currency='EUR',d=>d.ledger[0][2]=1.2,d=>d.bank[0][1]='unknown'])assert.throws(()=>run(f))
 for(const [f,code] of [[d=>d.bank.shift(),'TRACE'],[d=>d.payouts[0][4]='failed','STOP'],[d=>d.bank.push(['x','A',0]),'MULTIPLE'],[d=>d.payouts[0][2]=false,'MANUAL'],[d=>d.payouts[0][3]='in_progress','WAIT_REPORT']])assert(run(f).results[0].issues.includes(code))
 console.log('13 checks passed')
}
const [arg,out]=process.argv.slice(2)
const save=(path,x)=>writeFileSync(path,JSON.stringify(x,null,2),{flag:'wx'})
if(arg==='--test')test()
else if(arg==='--demo')save(out||'demo.json',demo)
else {
 assert(arg&&out,'node reconcile.mjs input.json output.json')
 const bytes=readFileSync(arg),r=reconcile(JSON.parse(bytes.toString().replace(/^\uFEFF/,'')))
 r.sha256=createHash('sha256').update(bytes).digest('hex')
 save(out,r)
 console.table(r.results.map(x=>({id:x.k,ledgerDelta:x.ledgerMinusPayout,bankDelta:x.bankMinusPayout,queue:x.issues.join('+')})))
 console.log('Unlinked bank lines:',r.unlinked.length)
}
