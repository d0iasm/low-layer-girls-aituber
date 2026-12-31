// エラトステネスのふるいで 50 までの素数を出力する
#include <stdbool.h>
#include <stdio.h>

#define LIMIT 50

int main(void) {
    bool composite[LIMIT + 1] = {false};
    for (int n = 2; n <= LIMIT; n++) {
        if (composite[n]) {
            continue;
        }
        printf("%d ", n);
        for (int m = n * n; m <= LIMIT; m += n) {
            composite[m] = true;
        }
    }
    printf("\n");
    return 0;
}
