.syntax unified
.thumb
.section .text
.word 0x20005000 // test replaces with this part's exact SRAM top
.word reset
.thumb_func
reset:
#ifdef F1
  ldr r0, =0x40021018
  ldr r1, =0x104
  str r1, [r0]
  ldr r0, =0x40010800
  ldr r1, =0x44224444
  str r1, [r0]
  movs r1, #32
  str r1, [r0, #16]
#ifdef GPIOG
  ldr r0, =0x40012000
  ldr r1, =0x24444444
  str r1, [r0, #4]
  ldr r1, =0x8000
  str r1, [r0, #16]
#endif
#else
  ldr r0, =0x40023830
  movs r1, #1
  str r1, [r0]
  ldr r0, =0x40020000
  ldr r1, =0x500
  str r1, [r0]
  movs r1, #32
  str r1, [r0, #24]
#endif
1: b 1b
