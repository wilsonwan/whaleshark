export default {
  valid: [
    "try{}catch(e){log(e)}",
    "try{}catch{throw Error()}",
    "p.catch(e=>log(e))",
    "p.then(ok,()=>{throw Error()})",
    "import fn from 'a';p.catch(fn)",
    "function f(fn){p.catch(fn)}",
    "p.then(ok)",
    "p.catch(({message})=>message)",
    "function fail(e){log(e)}p.catch(fail)",
  ],
  invalid: [
    "try{}catch{}",
    "try{}catch(e){returnValue(false)}",
    "p.catch(()=>false)",
    "p.then(ok,e=>0)",
    "function fail(e){}p.catch(fail)",
    "const fail=()=>0;p.then(ok,fail)",
    "try{}catch(e){if(x)throw Error()}",
    "try{}catch(e){e=1}",
    "p.catch(e=>{function f(e){log(e)}})",
  ],
};
