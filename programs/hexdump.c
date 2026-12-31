// 文字列をメモリ上のバイト列として 16 進数で出力する
#include <stdio.h>
#include <string.h>

int main(void) {
    const char *text = "Low Layer Girls";
    size_t length = strlen(text) + 1; // 終端の 0 も含める
    for (size_t offset = 0; offset < length; offset += 8) {
        printf("%04zx:", offset);
        for (size_t i = offset; i < offset + 8 && i < length; i++) {
            printf(" %02x", (unsigned char)text[i]);
        }
        printf("\n");
    }
    return 0;
}
