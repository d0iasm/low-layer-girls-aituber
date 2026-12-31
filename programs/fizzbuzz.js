// 1 から 15 までの FizzBuzz を 1 行で出力する
const words = [];
for (let n = 1; n <= 15; n++) {
  const word = (n % 3 === 0 ? "Fizz" : "") + (n % 5 === 0 ? "Buzz" : "");
  words.push(word || String(n));
}
console.log(words.join(" "));
