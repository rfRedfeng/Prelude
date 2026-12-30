// One Wasm instance owns one CPU. No host callbacks, heap, filesystem or UI.
#include <stddef.h>
#include "emu8051.h"

static struct em8051 cpu;
static uint8_t rom[65536];
static uint8_t loaded[65536];
static uint32_t sampled;
static unsigned fault;

// Freestanding build. The disassembler is never called by the execution path.
void disasm_setptrs(struct em8051 *unused) {}
void *memset(void *dest, int c, size_t n) {
    uint8_t *p = dest;
    for (size_t i = 0; i < n; i++) p[i] = c;
    return dest;
}
int rand(void) { return 0; } // deterministic reset value for unused serial buffer

// Direct read-modify-write operations use the output latch. The upstream
// bit-write operations already access that latch without calling this hook.
static uint8_t read_pins(struct em8051 *chip, uint8_t address) {
    switch (rom[chip->mPC]) {
    case 0x05: case 0x15: case 0xd5: // INC, DEC, DJNZ
    case 0x42: case 0x43: case 0x52: case 0x53: case 0x62: case 0x63:
        return chip->mSFR[address - 0x80];
    }
    unsigned port = (address - 0x80) >> 4;
    return sampled >> (port * 8);
}

static bool supported(uint8_t direct) {
    if (direct < 0x80) return true;  // Lower internal RAM.
    switch (direct - 0x80) {
    case REG_ACC: case REG_B: case REG_PSW: case REG_SP: case REG_DPL: case REG_DPH:
    case REG_P0: case REG_P1: case REG_P2: case REG_P3: return true;
    default: return false;
    }
}

// MCS-51 instruction widths, indexed by opcode, one row per high nibble.
// Only inspect executed instructions. Jump tables and unreachable data may
// contain arbitrary bytes, including immediates that resemble SFR addresses.
static unsigned check_instruction(uint16_t pc) {
    static const char widths[] =
        "1231121111111111" "3231121111111111" "3211221111111111" "3211221111111111"
        "2223221111111111" "2223221111111111" "2223221111111111" "2221232222222222"
        "2221132222222222" "3221221111111111" "2221112222222222" "2221333333333333"
        "2221121111111111" "2221131122222222" "1211121111111111" "1211121111111111";
    uint8_t op = rom[pc];
    unsigned n = widths[op] - '0';
    for (unsigned i = 0; i < n; i++)
        if (!loaded[(uint16_t)(pc + i)]) return 9;
    uint8_t arg = rom[(uint16_t)(pc + 1)];
    switch (op) {
    case 0xa5: return 10;  // Reserved on classic 8051, upstream treats it as NOP.
    case 0x10: case 0x20: case 0x30: case 0x72: case 0x82: case 0x92:
    case 0xa0: case 0xa2: case 0xb0: case 0xb2: case 0xc2: case 0xd2:
        return supported(arg & 0xf8) ? 0 : 8;  // Bit-addressable byte.
    case 0x83: case 0x93: {  // MOVC, read from code memory.
        unsigned base = op == 0x83 ? pc + 1 : (cpu.mSFR[REG_DPH] << 8) | cpu.mSFR[REG_DPL];
        return loaded[(uint16_t)(base + cpu.mSFR[REG_ACC])] ? 0 : 9;
    }
    case 0x85:  // MOV direct,direct encodes source before destination.
        if (!supported(rom[(uint16_t)(pc + 2)])) return 8;
        break;
    case 0x42: case 0x43: case 0x52: case 0x53: case 0x62: case 0x63:
    case 0xc0: case 0xd0: break;
    default:
        if ((op & 15) != 5 && !(op >= 0x86 && op <= 0x8f)
            && !(op >= 0xa6 && op <= 0xaf)) return 0;
    }
    return supported(arg) ? 0 : 8;
}

static void on_exception(struct em8051 *unused, int code) { fault = code + 1; }
static uint8_t no_xread(struct em8051 *unused, uint16_t address) { fault = 7; return 0; }
static void no_xwrite(struct em8051 *unused, uint16_t address, uint8_t value) { fault = 7; }

uint8_t *programmed(void) { return loaded; }

uint8_t *init(void) {
    cpu.mCodeMem = rom;
    cpu.mCodeMemMaxIdx = sizeof(rom) - 1;
    reset(&cpu, false);
    cpu.except = on_exception;
    cpu.xread = no_xread;
    cpu.xwrite = no_xwrite;
    for (int port = REG_P0; port <= REG_P3; port += 16)
        cpu.sfrread[port] = read_pins;
    return rom;
}

uint32_t latches(void) {
    return cpu.mSFR[REG_P0] | (cpu.mSFR[REG_P1] << 8) |
        (cpu.mSFR[REG_P2] << 16) | ((uint32_t)cpu.mSFR[REG_P3] << 24);
}

// Stop at the first changed latch. The network must be solved before the CPU
// can sample the terminals again, even within one user-specified interval.
unsigned advance(uint32_t levels, unsigned ticks) {
    sampled = levels;
    uint32_t before = latches();
    for (unsigned i = 1; i <= ticks; i++) {
        if (cpu.mTickDelay <= 1 && (fault = check_instruction(cpu.mPC))) return 0;
        tick(&cpu);
        if (fault) return 0;
        if (latches() != before) return i;
    }
    return ticks;
}

unsigned error_code(void) { return fault; }
