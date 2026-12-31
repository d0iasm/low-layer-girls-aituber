# 0 から 8 までを 2 進数にして、立っているビットの数を数える
def popcount(n):
    count = 0
    while n:
        n &= n - 1  # いちばん下の 1 を消す
        count += 1
    return count


for n in range(9):
    print(f"{n} = {n:04b} -> {popcount(n)}")
