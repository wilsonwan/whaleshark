import { writeFileSync } from "node:fs";
import { join } from "node:path";

export function offersAgent(dir: string) {
  const path = join(dir, "offers.cjs");
  writeFileSync(
    path,
    `
const fs=require("node:fs");
const saved=__filename+".login";
const line=data=>console.log(JSON.stringify({jsonrpc:"2.0",...data}));
const sessionId="example";
const update=availableCommands=>line({method:"session/update",params:{sessionId,update:{sessionUpdate:"available_commands_update",availableCommands}}});
const multiple=fs.existsSync(__filename+".models");
const options=["profile","ink","mode",...(multiple?["model"]:[])].map((id,index)=>{
 const values=[["reporter","poet"],["blue","green"],[multiple?"auto":"write","plan"],["a","b"]][index];
 return {type:"select",id,name:id,category:["mode","model"].includes(id)?id:"agent",currentValue:values[0],options:[{name:"Group",group:"group",options:values.map(value=>({value,name:value,description:"Choose "+value}))}]};
});
const visible=()=>options.filter(item=>item.id!=="ink"||(!fs.existsSync(__filename+".retired")&&options[3]?.currentValue!=="b"));
if(process.argv[2]==="login"){
 console.log("Account code?");
 process.stdin.once("data",chunk=>{
 if(chunk.toString().trim()!=="1234")process.exit(1);
 fs.writeFileSync(saved,"ok");
 process.exit(0);
 });
}else require("node:readline").createInterface({input:process.stdin}).on("line",text=>{
 const {id,method,params}=JSON.parse(text);
 let result={};
 if(method==="initialize"){
 result={protocolVersion:1,agentCapabilities:{loadSession:true,auth:{status:{}}},authMethods:[
 {type:"agent",id:"device",name:"Device"},
 {type:"terminal",id:"login",name:"Terminal",args:["login"]},
 {type:"environment",id:"token",name:"Key",variables:["INK_TOKEN"]}]};
 }else if(method==="auth/status")result={state:fs.existsSync(saved)?"authenticated":"unknown"};
 else if(method==="authenticate"){
 if(params.methodId!=="device")throw Error();
 fs.writeFileSync(saved,"ok");
 result={url:"https://example.org/verify"};
 }else if(method==="session/new"||method==="session/load"){
 result={sessionId,configOptions:visible()};
 update([{name:"first"}]);
 update([{name:"draw",input:{hint:"color"}},{name:"plan"},{name:"dye",skill:true}]);
 }else if(method==="session/set_config_option"){
 visible().find(item=>item.id===params.configId).currentValue=params.value;
 result={configOptions:visible()};
 }else if(method==="session/prompt"){
 update([]);
 const answer=visible().map(item=>item.currentValue).join(" ");
 fs.writeFileSync(__filename+".prompt",answer);
 line({method:"session/update",params:{sessionId,update:{sessionUpdate:"agent_message_chunk",content:{type:"text",text:answer}}}});
 result={stopReason:"end_turn"};
 }
 line({id,result});
});
`,
  );
  return { action: "add" as const, command: process.execPath, args: [path], env: {}, name: "Ink" };
}
