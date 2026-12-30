#pragma once
#include <stdint.h>

#define REG(address) (*(volatile uint32_t *)(address))
#define RAM(index) REG(0x20000000u + 4u * (index))
#define TIM(offset) REG(0x40000400u + (offset))
#define RTC(offset) REG(0x40002800u + (offset))
#define IWDG(offset) REG(0x40003000u + (offset))
#define UART(offset) REG(0x40011000u + (offset))
#define ADC(offset) REG(0x40012000u + (offset))
#define PA(offset) REG(0x40020000u + (offset))
#define PB(offset) REG(0x40020400u + (offset))
#define RCC(offset) REG(0x40023800u + (offset))

static void print_byte(uint32_t value) {
    while (!(UART(0) & (1u << 7))) {}
    UART(4) = value;
}

static void calendar(void) {
    REG(0x40007000) |= 1u << 8;         // PWR_CR.DBP
    RCC(0x70) = 1;
    while (!(RCC(0x70) & 2)) {}
    RCC(0x70) = 0x8101;                 // RTCCLK = LSE
    RTC(0x24) = 0xca;
    RTC(0x24) = 0x53;
    RTC(0x0c) = 128;
    while (!(RTC(0x0c) & 64)) {}
    RTC(0x10) = 0x7f00ff;
    RTC(4) = 0x246228;                  // Wednesday 2024-02-28
    RTC(0) = 0x235959;
    RTC(0x0c) = 0;
    RTC(0x24) = 0xff;
    RTC(0x50) = 0xcafe;
}
