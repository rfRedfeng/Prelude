"""Inspect our own bounded M4 fixtures. This probe does not supply an NVIC."""
import json
import struct
import sys
from pathlib import Path

from unicorn import Uc, UcError, UC_ARCH_ARM, UC_ERR_EXCEPTION, UC_MODE_MCLASS, UC_MODE_THUMB, UC_PROT_READ, UC_PROT_EXEC
from unicorn import arm_const as arm

if not __debug__:
    raise RuntimeError('Checks require Python assertions enabled')

FLASH = 0x08000000
RAM = 0x20000000
RESULT = RAM + 0x2000
CLOCK, MODE, DATA = 0x40023830, 0x40020400, 0x40020414
GUARD = b'\xca' * 4


def probe(root, name):
    image = (root / (name + '.bin')).read_bytes()
    labels = {key: int(address, 16) for address, _, key in
              (line.split() for line in (root / (name + '.nm')).read_text().splitlines())}
    sp, pc = struct.unpack_from('<II', image)
    assert pc == labels['reset'] | 1 and sp == RAM + 65536
    assert struct.unpack_from('<I', image, 11 * 4)[0] == labels['supervisor'] | 1
    cpu = Uc(UC_ARCH_ARM, UC_MODE_THUMB | UC_MODE_MCLASS)
    cpu.ctl_set_cpu_model(arm.UC_CPU_ARM_CORTEX_M4)
    cpu.mem_map(FLASH, 65536, UC_PROT_READ | UC_PROT_EXEC)
    cpu.mem_write(FLASH, image)
    cpu.mem_map(RAM, 65536)
    cpu.mem_write(RESULT - 4, GUARD * 4)
    cpu.reg_write(arm.UC_ARM_REG_SP, sp)
    cpu.reg_write(arm.UC_ARM_REG_PC, pc)
    state = {CLOCK: 0, MODE: 0, DATA: 0}
    writes = []

    def read(cpu, offset, size, base):
        addr = base + offset
        assert size == 4 and addr in state and (addr == CLOCK or state[CLOCK] & 2)
        return state[addr]

    def write(cpu, offset, size, value, base):
        addr = base + offset
        assert size == 4 and addr in state and (addr == CLOCK or state[CLOCK] & 2)
        state[addr] = value
        if addr == DATA:
            writes.append({'mode': state[MODE], 'odr': value})

    for base in (0x40020000, 0x40023000):
        cpu.mmio_map(base, 4096, read, base, write, base)

    reg = cpu.reg_read
    checkpoints = []
    comparisons = 0
    for _ in range(256):
        pc = reg(arm.UC_ARM_REG_PC)
        assert FLASH <= pc < FLASH + len(image)
        if pc == labels['sum_written']:
            assert [reg(r) for r in (arm.UC_ARM_REG_R1, arm.UC_ARM_REG_R2, arm.UC_ARM_REG_R3)] == [12, 34, 46]
            assert cpu.mem_read(RAM + 64, 4) == struct.pack('<I', 46)
            checkpoints.append('sum')
        if pc == labels['larger']:
            comparisons += 1
        if pc == labels['max_written']:
            assert comparisons == 10 and reg(arm.UC_ARM_REG_R0) == 91
            assert cpu.mem_read(RESULT - 4, 12) == GUARD + struct.pack('<I', 91) + GUARD
            checkpoints.append('maximum')
        if pc == labels['copy_checked']:
            entry = (reg(arm.UC_ARM_REG_SP), reg(arm.UC_ARM_REG_R4))
            assert entry[0] % 8 == 0 and reg(arm.UC_ARM_REG_R0) == RESULT
            assert reg(arm.UC_ARM_REG_R1) == labels['message']
            checkpoints.append('entry')
        if pc == labels['copy_returned']:
            assert cpu.mem_read(RESULT - 4, 15) == GUARD + b'M4 lab\0' + GUARD
            assert reg(arm.UC_ARM_REG_R0) == RESULT and reg(arm.UC_ARM_REG_SP) == entry[0]
            preserved = reg(arm.UC_ARM_REG_R4) == entry[1]
            assert preserved == (name != 'corrupt')
            checkpoints.append('return')
        if pc == labels['sum5']:
            args = [reg(r) for r in (arm.UC_ARM_REG_R0, arm.UC_ARM_REG_R1, arm.UC_ARM_REG_R2, arm.UC_ARM_REG_R3)]
            frame = reg(arm.UC_ARM_REG_SP)
            assert args == [5, 10, 15, 20] and frame % 8 == 0
            assert cpu.mem_read(frame, 4) == struct.pack('<I', 25)
            checkpoints.append('args')
        if pc == labels['about_to_return']:
            assert reg(arm.UC_ARM_REG_R0) == 75 and reg(arm.UC_ARM_REG_SP) == frame
            assert reg(arm.UC_ARM_REG_R3) == 0xffffff80 and reg(arm.UC_ARM_REG_R2) == 0xfe
            assert reg(arm.UC_ARM_REG_R1) == labels['bytes'] + 2 and reg(arm.UC_ARM_REG_APSR) >> 28 == 3
            checkpoints.append('flags')
        if pc == labels['sum_returned']:
            assert reg(arm.UC_ARM_REG_R0) == 75 and reg(arm.UC_ARM_REG_SP) == sp
            checkpoints.append('sum5')
        if pc == labels['before_svc']:
            assert checkpoints == ['sum', 'maximum', 'entry', 'return', 'args', 'flags', 'sum5']
            assert [w['odr'] for w in writes] == [2, 1]
            assert all(w['mode'] == (1 if name == 'one-output' else 5) for w in writes)
            print(f'{name}: sum=46 max=91 sum5=75 NZCV=0011 copy+NUL=ok SP=ok R4={"ok" if preserved else "FAIL (expected)"}')
            try:
                cpu.emu_start(pc | 1, 0, count=1)
            except UcError as exc:
                if exc.errno != UC_ERR_EXCEPTION:
                    raise
                print('SVC: unverified (UC_ERR_EXCEPTION, no exception controller)')
                return writes
            raise RuntimeError('SVC behavior changed. Inspect vector entry and return before updating this test.')
        cpu.emu_start(pc | 1, 0, count=1)
    raise RuntimeError('Did not reach SVC within the instruction limit')


if __name__ == '__main__':
    root = Path(sys.argv[1])
    rows = {name: probe(root, name) for name in ('normal', 'one-output', 'corrupt')}
    (root / 'ports.json').write_text(json.dumps(rows))
