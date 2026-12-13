import {rows,root} from './check.mjs'
import {pathToFileURL} from 'node:url'
import fs from 'node:fs'
const {analyzeSteps,ENGINE_VERSION}=await import(pathToFileURL(root+'/gateway/src/care/engine.ts'))
const results=rows.map(([kind,text,name,accept,condition],i)=>{
const service={id:701,name,branchId:77,price:8000,priceMin:8000,priceMax:8000,durationMin:30,online:true,categoryId:1}
const {steps,skipped}=analyzeSteps([{order:1,title:'Рекомендации',fields:[{key:'v',type:'textarea',label:'',required:false,value:text}]}],{date:'2032-02-20',specialty:'Терапевт',title:'Приём терапевта',services:[service]})
const s=steps[0]
const extracted=steps.length===1&&s.kind===kind&&!!s.quote&&text.includes(s.quote)
const cond=steps.length===1&&(condition?!!s.condition&&text.includes(s.condition)&&s.condition.toLowerCase().includes(condition.toLowerCase()):!s.condition)
const match=steps.length===1&&(accept==='1'?s.match?.serviceId===service.id&&s.match.serviceName===name&&s.match.branchId===service.branchId:s.match===null)
const ok=extracted&&cond&&match
console.log(i+1,ok,extracted,cond,match,steps.map(x=>[x.kind,x.condition,x.match?.serviceName]))
return {id:i+1,ok,extracted,cond,match,steps,skipped}
})
console.log(ENGINE_VERSION,results.filter(r=>r.ok).length)
fs.writeFileSync('MyDoc-Design/holdout7/results.json',JSON.stringify({ENGINE_VERSION,results},null,2))
