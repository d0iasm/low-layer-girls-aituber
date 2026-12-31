// フィボナッチ数列をイテレータで作り、最初の 10 項を出力する
struct Fib {
    a: u64,
    b: u64,
}

impl Iterator for Fib {
    type Item = u64;

    fn next(&mut self) -> Option<u64> {
        let value = self.a;
        self.a = self.b;
        self.b += value;
        Some(value)
    }
}

fn main() {
    let fib = Fib { a: 0, b: 1 };
    let terms: Vec<String> = fib.take(10).map(|n| n.to_string()).collect();
    println!("{}", terms.join(" "));
}
