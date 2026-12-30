# Teaching circuit. GPIO0 = run, GPIO3 = chase, GPIO1 = active-low key.
# GPIO4..7 = D1..4, GPIO10 = direction marker.
.section .text
.globl _start
_start:
  li t0,0x60004000
  li t3,0x60009000
  li t2,0x1200
  sw t2,0x4(t3)
  sw t2,0x8(t3)
  sw t2,0x10(t3)
  sw t2,0x14(t3)
  sw t2,0x18(t3)
  sw t2,0x1c(t3)
  sw t2,0x20(t3)
  sw t2,0x2c(t3)
  li t2,128
  sw t2,0x564(t0)
  sw t2,0x568(t0)
  sw t2,0x56c(t0)
  sw t2,0x570(t0)
  sw t2,0x57c(t0)
  sw zero,4(t0)
  li t1,0x4f0
  sw t1,32(t0)
  li s0,0
  li s1,0
  li s2,2
  li s3,0
  li s4,0
poll:
  lw t1,60(t0)
  andi t2,t1,2
  beqz s2,no_key
  bnez t2,no_key
  xori s1,s1,1
no_key:
  mv s2,t2
  andi t3,t1,1
  beqz t3,off
  andi t3,t1,8
  beqz t3,single
  addi s3,s3,1
  li t3,4096
  bltu s3,t3,emit
  li s3,0
  beqz s1,forward
  addi s0,s0,-1
  j wrap
forward:
  addi s0,s0,1
wrap:
  andi s0,s0,3
  j emit
single:
  li s0,0
  li s3,0
emit:
  li t4,16
  sll t4,t4,s0
  j write
off:
  li s0,0
  li s3,0
  li t4,0
write:
  slli t5,s1,10
  or t4,t4,t5
  beq t4,s4,poll
  mv s4,t4
  sw t4,4(t0)
  j poll
