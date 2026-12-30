"""Execute only the two generated probes on Unicorn. The MMIO subset is local."""
import struct
import sys
from pathlib import Path

from unicorn import Uc, UC_ARCH_ARM, UC_MODE_MCLASS, UC_MODE_THUMB, UC_PROT_READ, UC_PROT_EXEC
from unicorn.arm_const import UC_CPU_ARM_CORTEX_M4, UC_CPU_ARM_CORTEX_M33, UC_ARM_REG_SP, UC_ARM_REG_PC


# Addresses from ST's STM32F401xE and STM32C562xx device headers.
PROFILES = {
    'f401': (UC_CPU_ARM_CORTEX_M4, 0x18000, 0x40023830, 0x40020000),
    'c562': (UC_CPU_ARM_CORTEX_M33, 0x20000, 0x44020C8C, 0x42020000),
}


class GpioProbe:
    def __init__(self, clock, port):
        self.clock, self.port = clock, port
        self.enabled = self.level = self.reads = 0
        # Begin with both tested pins out of GPIO mode. Ignore untested pins.
        self.mode = 0xC03
        self.writes = []

    def read(self, cpu, offset, size, region):
        address = region + offset
        if size == 4 and address == self.clock:
            return self.enabled
        if size == 4 and self.enabled:
            if address == self.port:
                return self.mode
            if address == self.port + 0x10 and self.mode & 3 == 0:
                self.reads += 1
                return self.level
        raise ValueError(f'unmodeled read {address:#x} ({size})')

    def write(self, cpu, offset, size, value, region):
        address = region + offset
        if size == 4 and address == self.clock and value == 1:
            self.enabled = value
            return
        if size == 4 and self.enabled:
            if address == self.port and value == 1 << 10:
                self.mode = value
                return
            if address == self.port + 0x18 and self.mode == 1 << 10 and value in (1 << 5, 1 << 21):
                self.writes.append(value)
                return
        raise ValueError(f'unmodeled write {address:#x} ({size}) = {value:#x}')


def run(name, image):
    model, ram, clock, port = PROFILES[name]
    sp, pc = struct.unpack_from('<II', image)
    if sp != 0x20000000 + ram or not (pc & 1 and 0x08000008 < pc < 0x08000000 + len(image)):
        raise ValueError('invalid probe vectors')
    cpu = Uc(UC_ARCH_ARM, UC_MODE_THUMB | UC_MODE_MCLASS)
    cpu.ctl_set_cpu_model(model)
    cpu.mem_map(0x08000000, 0x80000, UC_PROT_READ | UC_PROT_EXEC)
    cpu.mem_write(0x08000000, image)
    cpu.mem_map(0x20000000, ram)
    cpu.reg_write(UC_ARM_REG_SP, sp)
    regs = GpioProbe(clock, port)
    for base in (clock & ~4095, port):
        cpu.mmio_map(base, 4096, regs.read, base, regs.write, base)

    for line in sys.stdin:
        regs.level = int(line)
        regs.writes.clear()
        regs.reads = 0
        # Bound by instruction count, never interpreted as real elapsed time.
        cpu.emu_start(pc, 0, count=128)
        pc = cpu.reg_read(UC_ARM_REG_PC) | 1
        # The first write may finish the previous poll. Compare the final two.
        if regs.reads < 2 or len(regs.writes) < 2 or regs.writes[-1] != regs.writes[-2]:
            raise RuntimeError('no stable response')
        print(regs.writes[-1], flush=True)


if __name__ == '__main__':
    run(sys.argv[1], Path(sys.argv[2]).read_bytes())
