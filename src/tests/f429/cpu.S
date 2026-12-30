.syntax unified
.thumb
.cpu cortex-m4

.section .vectors,"a"
.word stack_top, reset
.rept 9
.word 0
.endr
.word supervisor
.rept 3
.word 0
.endr
.word tick, irq0

.text
.global reset
.thumb_func
reset:
    movs r0, #1
    msr control, r0
    isb
    movs r0, #0
    msr control, r0
    cpsid i
    mrs r1, control
    mrs r2, msp
before_svc:
    svc #22
after_svc:
    mrs r3, control
    wfi
forever:
    b forever

.thumb_func
supervisor:
    mrs r6, ipsr
    movs r0, #0
    msr control, r0
    isb
    bx lr

.thumb_func
tick:
    adds r4, #1
    bx lr

.thumb_func
irq0:
    adds r5, #1
    bx lr

use_psp:
    ldr r0, =0x20020004
    msr psp, r0
    movs r0, #3
    msr control, r0
    isb
    svc #22
psp_return:
    wfi
    b forever

dsp:
    ldr r1, =0x0003fffe
    ldr r2, =0x00050004
    movs r0, #10
    smlad r3, r1, r2, r0
    wfi
    b forever

primask:
    cpsid i
    mrs r0, primask
    cpsie i
    b forever

mmio:
    ldr r1, =0x40020414
    ldrh r0, [r1]
    strb r0, [r1]
    b forever

scs:
    movs r0, #1
    msr control, r0
    isb
    ldr r1, =0xe000ed08
    ldr r0, [r1]
    b forever

ccm:
    ldr r1, =0x10000000
    ldr r0, [r1]
    b forever

flash_store:
    ldr r1, =0x08000000
    str r0, [r1]
    b forever

bad_fetch:
    ldr r0, =0x20000001
    bx r0

undefined_op:
    udf #7

.thumb_func
bad_return:
    movs r0, #0
    str r0, [sp, #28]
    bx lr

inspect_svc:
    svc #22
    ldr r4, =0xe000ed08
    ldr r10, [r4]
    wfi
    b forever
.thumb_func
read_svc:
    ldr r4, =0xe000ed04
    ldrb r5, [r4]
    ldrb r6, [r4, #1]
    ldrh r7, [r4]
    ldr r8, [r4]
    ldrh r9, [r4, #2]
    bx lr

nested:
    ldr r0, =0xe000e100
    movs r1, #1
    str r1, [r0]
    ldr r0, =0xe000ed23
    movs r1, #0xf0
    strb r1, [r0]
    ldr r0, =0xe000ed04
    movs r1, #(1 << 26)
    str r1, [r0]
    wfi
    b forever
.thumb_func
outer:
    ldr r4, =0xe000ed04
    ldr r5, [r4]
    ldr r0, =0xe000e200
    movs r1, #1
    str r1, [r0]
    ldr r6, [r4]
    bx lr
.thumb_func
inner:
    ldr r7, [r4]
    bx lr
