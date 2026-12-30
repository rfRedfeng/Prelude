// PA0 reads the solved switch level and PA5 drives a loaded LED.
// RM0008/RM0041 (F1), RM0090/RM0368 (F4) common register subset.
typedef unsigned int word;
extern const word stack_top;
void reset(void);
__attribute__((section(".vectors"),used))
const word vectors[] = { (word)&stack_top, (word)reset };
#define REG(addr) (*(volatile word *)(addr))
#ifdef F1
#define GPIO 0x40010800
#define IDR REG(GPIO+8)
#define BSRR REG(GPIO+16)
#else
#define GPIO 0x40020000
#define IDR REG(GPIO+16)
#define BSRR REG(GPIO+24)
#endif
void reset(void) {
    // Verify that even the top word of the selected SRAM is backed by RAM.
    REG((word)&stack_top - 4) = MODEL;
#ifdef F1
    REG(0x40021018) |= 4;
    REG(GPIO) = (REG(GPIO) & ~(15u << 20)) | (2u << 20);
#else
    REG(0x40023830) |= 1;
    REG(GPIO) = (REG(GPIO) & ~(3u << 10)) | (1u << 10);
#endif
    for (;;) BSRR = IDR & 1 ? (1u << 5) : (1u << 21);
}
