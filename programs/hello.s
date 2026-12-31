# 文字列を標準出力に書いて終了する（Linux x86-64）
    .intel_syntax noprefix
    .global _start

    .section .rodata
msg:
    .ascii "Hello, low layer!\n"
    .set msg_len, . - msg

    .text
_start:
    mov eax, 1                  # write(1, msg, msg_len)
    mov edi, 1
    lea rsi, [rip + msg]
    mov edx, msg_len
    syscall
    mov eax, 60                 # exit(0)
    xor edi, edi
    syscall
