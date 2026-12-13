export default {
  valid: [
    "expect(run(Date.now()))",
    "const data={time:Date.now()};expect(data)",
    "expect(new Date(1))",
    "const t=Date.now();function f(t){expect(t)}",
    "let t=Date.now();t=2;expect(t)",
  ],
  invalid: [
    "expect(Date.now())",
    "assert(performance.now()>0)",
    "expect(process.hrtime())",
    "expect(process.hrtime.bigint())",
    "expect(new Date())",
    "expect(new Date().getTime())",
    "const start=Date.now();const elapsed=end-start;assert(elapsed<10)",
    "let t;t=Date.now();expect(t)",
  ],
};
