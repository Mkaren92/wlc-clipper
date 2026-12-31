// The sums of "Find the reactions" in a program of their own (find.js starts it with `run`): they keep
// one processor busy for seconds, and the dashboard is reading live streams meanwhile. What is asked
// comes in as JSON on the standard input, and the answer goes out the same way.
import { findReactions } from './react.js';

let text = '';
process.stdin.setEncoding('utf8');
for await (const piece of process.stdin) text += piece;
let answer;
try {
  answer = { found: findReactions(JSON.parse(text)) };
} catch (error) {
  answer = { problem: error.message };
}
process.stdout.write(JSON.stringify(answer));
