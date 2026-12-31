# 1 から 15 までの FizzBuzz（Linux x86-64）
    .intel_syntax noprefix
    .global _start

    .section .rodata
s_fizz:     .ascii "Fizz\n"
s_buzz:     .ascii "Buzz\n"
s_fizzbuzz: .ascii "FizzBuzz\n"

    .text
_start:
    mov ebx, 1                  # 数える数
next:
    mov eax, ebx
    xor edx, edx
    mov ecx, 15
    div ecx                     # 15 で割った余りが edx
    test edx, edx
    jz fizzbuzz
    mov eax, ebx
    xor edx, edx
    mov ecx, 3
    div ecx
    test edx, edx
    jz fizz
    mov eax, ebx
    xor edx, edx
    mov ecx, 5
    div ecx
    test edx, edx
    jz buzz
    mov eax, ebx                # どれでも割り切れなければ数字
    call print_num
    jmp step
fizzbuzz:
    lea rsi, [rip + s_fizzbuzz]
    mov edx, 9
    jmp print
fizz:
    lea rsi, [rip + s_fizz]
    mov edx, 5
    jmp print
buzz:
    lea rsi, [rip + s_buzz]
    mov edx, 5
print:
    mov eax, 1                  # write(1, rsi, rdx)
    mov edi, 1
    syscall
step:
    inc ebx
    cmp ebx, 15
    jle next
    mov eax, 60                 # exit(0)
    xor edi, edi
    syscall

# rax を 10 進数にして 1 行で出力する
print_num:
    lea rsi, [rip + buf_end]    # 後ろの桁から前へ書いていく
    mov byte ptr [rsi], 10      # 行末の改行
    mov ecx, 10
digit:
    xor edx, edx
    div rcx                     # rax を 10 で割る。余りは rdx
    add dl, 48                  # 数字の文字にする
    dec rsi
    mov [rsi], dl
    test rax, rax
    jnz digit
    lea rdx, [rip + buf_end + 1]
    sub rdx, rsi                # 書いた文字数
    mov eax, 1                  # write(1, rsi, rdx)
    mov edi, 1
    syscall
    ret

    .bss
buf:     .skip 20
buf_end: .skip 1
