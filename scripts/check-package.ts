import { checkPackage } from "./package-check.ts";

await checkPackage(process.argv[2]);
console.log("The desktop package passed every check");
