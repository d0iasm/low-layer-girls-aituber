# NOR だけで足し算をする: 25 + 17（Linux x86-64）
    .intel_syntax noprefix
    .global _start

    .text
# rax = NOR(rdi, rsi)
nor:
    mov rax, rdi
    or rax, rsi
    not rax
    ret

_start:
    mov ebx, 25                 # a
    mov r12d, 17                # b
add_loop:
    test r12, r12               # 繰り上がりがなくなれば終わり
    jz done
    mov rdi, rbx
    mov rsi, rbx
    call nor                    # NOT a
    mov r13, rax
    mov rdi, r12
    mov rsi, r12
    call nor                    # NOT b
    mov rdi, r13
    mov rsi, rax
    call nor                    # a AND b
    mov r13, rax
    mov rdi, rbx
    mov rsi, r12
    call nor                    # a NOR b
    mov rdi, rax
    mov rsi, r13
    call nor                    # a XOR b
    mov rbx, rax                # a = 繰り上がりなしの和
    lea r12, [r13 + r13]        # b = 繰り上がり（1 ビット左へ）
    jmp add_loop
done:
    mov rax, rbx
    call print_num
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
