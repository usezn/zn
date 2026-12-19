const { evaluate } = require('zn-gate/lib/rules');

// zn-gate reads .znrules from the folder you run node in (your project root),
// so run this file from the folder that holds .znrules:
const res = evaluate("Here is the PROJECT_TITAN_SECRET document");
console.log("Custom rule verdict:", res.verdict, "rule:", res.rule);
