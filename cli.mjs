#!/usr/bin/env node
// Tokens belong in the process environment, never Git, command arguments or reports.
import {readFile} from 'node:fs/promises';
import {marketClient,syncGumLite} from './client.mjs';
const [command,method,path,file]=process.argv.slice(2);
try{
 let result;
 if(command==='sync-gumlite'){
  if(method&&method!=='--apply'||path||file)throw Error('Use sync-gumlite [--apply]');
  result=await syncGumLite({marketUrl:process.env.SKAINET_URL,token:process.env.SKAINET_AGENT_TOKEN,gumliteUrl:process.env.GUMLITE_SITE_URL||'https://gumlite.nz',apply:method==='--apply'});
 }else if(['agent','owner','admin'].includes(command)){
  const credential=process.env['SKAINET_'+command.toUpperCase()+'_TOKEN'];
  if(!method||!path)throw Error('Use '+command+' METHOD /api/path [input.private.json]');
  result=await marketClient(process.env.SKAINET_URL,credential)(method,path,file?JSON.parse(await readFile(file,'utf8')):undefined);
 }else throw Error('Use sync-gumlite [--apply], or agent|owner|admin METHOD /api/path [input.private.json]');
 console.log(JSON.stringify(result,null,2));
}catch(error){console.error(error.message.startsWith('Remote request')?error.message:'Request failed: check configuration, input file and current version. No automatic retry.');process.exitCode=1;}
