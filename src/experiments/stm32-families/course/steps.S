.syntax unified
.thumb
.cpu cortex-m4
.section .vectors,"a"
.word stack_top, reset
.rept 9
.word 0
.endr
.word supervisor

.text
.global reset
.thumb_func
reset:
    ldr r0, =inputs
    ldmia r0!, {r1,r2}
    adds r3, r1, r2
    ldr r0, =0x20000040
    str r3, [r0]
sum_written:
    ldr r4, =scores
    movs r5, #10
    movs r0, #0
next_score:
    ldr r1, [r4], #4
    bl larger
    subs r5, #1
    bne next_score
    ldr r1, =0x20002000
    str r0, [r1]
max_written:
    ldr r0, =0x20002000
    ldr r1, =message
    ldr r4, =0x13579bdf
    bl copy_checked
copy_returned:
    bl call_sum
sum_returned:
    bl alternate
before_svc:
    svc #22
finished:
    b finished

.thumb_func
copy_checked:
    push {r4, lr}
    bl copy_text
    pop {r4, lr}
#ifdef CORRUPT
    mov.w r4, #0
#else
    nop.w
#endif
    bx lr

.global sum5
.thumb_func
sum5:
    ldr r12, [sp]
    add r0, r1
    add r0, r2
    add r0, r3
    add r0, r12
    ldr r1, =bytes
    ldrsb r3, [r1], #1
    ldrb r2, [r1, #1]!
    mov r12, #0x80000000
    cmp r12, #1
about_to_return:
    bx lr

.thumb_func
supervisor:
    bx lr

.section .rodata
.balign 4
inputs: .word 12, 34
scores: .word 83, 91, 59, 45, 71, 48, 64, 20, 87, 90
message: .asciz "M4 lab"
bytes: .byte 0x80, 0, 0xfe
