import fs from 'node:fs'
import {execFileSync} from 'node:child_process'
import {createHash} from 'node:crypto'
export const root='C:/Users/user2/.codex/worktrees/mydoc-design/MyDoc-DrDev-Nexus'
const rev='69da061a8d500ff3d34b9fa12a4205cdbacf3662'
const git=(...a)=>execFileSync('git',['-C',root,...a],{encoding:'utf8'}).replaceAll('\r','')
const read=f=>fs.readFileSync(f,'utf8').replaceAll('\r','')
const sha=s=>createHash('sha256').update(s).digest('hex')
const norm=s=>s.toLowerCase().replaceAll('ё','е').replace(/[^\p{L}\p{N}]/gu,'')
const list=git('ls-tree','-r','--name-only',rev,'gateway/test').trim().split('\n')
git('diff','--exit-code',rev,'--','gateway/test')
const files=[...list.map(f=>root+'/'+f),'independent.json','holdout5/gold.json','holdout6/gold.txt']
const base=files.map(f=>norm(read(f))).join('\n')
export const rows=read('MyDoc-Design/holdout7/gold.txt').trim().split('\n').map(l=>l.split('|'))
const hits=rows.filter(r=>base.includes(norm(r[1])))
console.log(files.length,hits,new Set(rows.map(r=>norm(r[1]))).size)
if(hits.length)throw Error('overlap')
const stats={rev,files:files.length,base:sha(base)}
for(const file of ['gateway/src/care/engine.ts','gateway/src/care/context.ts','contracts/api.ts']){
const data=git('show',rev+':'+file)
if(data!==read(root+'/'+file))throw Error(file)
stats[file]=sha(data)}
for(const f of ['MyDoc-Design/holdout7/gold.txt','MyDoc-Design/holdout7/method.md','holdout5/gold.json','holdout6/gold.txt'])stats[f]=sha(read(f))
const manifest='MyDoc-Design/holdout7/manifest.json'
const out=JSON.stringify(stats,null,2)
if(!fs.existsSync(manifest))fs.writeFileSync(manifest,out,{flag:'wx'})
if(read(manifest)!==out)throw Error('changed')

