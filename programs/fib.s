# フィボナッチ数列の最初の 10 項を出力する（Linux x86-64）
    .intel_syntax noprefix
    .global _start

    .text
_start:
    xor ebx, ebx                # a = 0
    mov r12d, 1                 # b = 1
    mov r13d, 10                # 残りの回数
next:
    mov rax, rbx
    call print_num
    lea rax, [rbx + r12]        # a + b
    mov rbx, r12                # a = b
    mov r12, rax                # b = a + b
    dec r13
    jnz next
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
