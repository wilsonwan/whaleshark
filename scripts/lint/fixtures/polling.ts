export default {
  valid: [
    "for(await sleep(10);ok;){await read()}",
    "for(const x of await delay(4)){}",
    "while(ok)await read()",
    "for(;;){stamp(Date.now());await event()}",
    "while(Date.now()<end)work()",
    "while(ok){const cb=async()=>await sleep(3)}",
    "while(ok)await delay(0)",
  ],
  invalid: [
    "while(Date.now()<end){for(const x of xs)await read(x)}",
    "async function f(){while(Date.now()<end){for await(const x of xs){use(x)}}}",
    "while(ok){Date.now()<end&&await next()}",
    "while(ok)await sleep(1)",
    "do{await read()}while(Date.now()<end)",
    "for(;await delay(5);){}",
    "for(;;await sleep(5)){}",
    "for(const x of xs){if(performance.now()>end)break;await event()}",
    "while(ok)await new Promise(r=>setTimeout(r,3))",
    "const end=Date.now()+5;while(t<end)await read()",
    "async function f(){for await(const x of xs){if(Date.now()>end)break}}",
  ],
};
