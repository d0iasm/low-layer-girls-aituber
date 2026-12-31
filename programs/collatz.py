# コラッツ予想: 27 から始めて 1 になるまでの回数と最大値を出力する
def collatz(n):
    while n != 1:
        yield n
        n = n // 2 if n % 2 == 0 else 3 * n + 1
    yield 1


steps = list(collatz(27))
print(f"steps: {len(steps) - 1}")
print(f"max: {max(steps)}")
print("last:", " ".join(str(n) for n in steps[-5:]))
