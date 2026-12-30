"""Compile the pinned Thumb interpreter, applying M4 adaptations only in lab/."""
import hashlib
import sys
import os
from pathlib import Path
import shutil
import subprocess
import tarfile
import tempfile

HERE = Path(__file__).resolve().parent
LAB = HERE.parents[2] / "lab"
OUT = LAB / "stm32-f4"
ARCHIVE = LAB / "stm32-f1" / "hal" / "core.tgz"
SHA256 = "e58d1181e619064a68007fe6a70fff32ad1cc52c6b7c569f85054d8bc371798e"


def once(src, old, new):
    if src.count(old) != 1:
        raise ValueError(f"unexpected upstream pattern {old!r}")
    return src.replace(old, new)


def adapt(file, src):
    if file == "mem.rs":
        # Fail closed on attempted self-programming. Report the starting
        # address of an unmapped word rather than its last byte.
        for delta in (1, 3):
            src = src.replace(f"self.bad.set(Some(addr.wrapping_add({delta})));",
                              "self.bad.set(Some(addr));")
        for width in (16, 32):
            i = src.index("} else if self.in_flash(addr) {", src.index(f"fn write{width}(&mut self, addr: u32, v: u{width}) {{"))
            j = src.index("} else if let Some(idx)", i)
            src = src[:i] + """} else if self.in_flash(addr) {
            self.bad.set(Some(addr));
            return;
        """ + src[j:]
        src = once(src, "// flash protection: guest stores are ignored (see struct docs)",
                   "self.bad.set(Some(addr));")
    if file == "thumb.rs":
        src = src.replace("#[inline(always)]\n#[inline(always)]", "#[inline(always)]")
        # Disable instruction fusion, including lookahead beyond a stop point.
        start = src.index("fn fusion_live() -> bool {")
        src = src[:start] + "fn fusion_live() -> bool { false" + src[src.index("\n}", start):]
        # System registers. Guest access checks are separate from debugger reads.
        src = once(src, "cpu.regs.primask = (o >> 4) & 1;",
                   "if super::current_privileged(cpu) { cpu.regs.primask = (o >> 4) & 1; crate::yield_cpu(); }")
        i = src.index("cpu.regs.r[rd] = match sysm {")
        j = src.index("adv(cpu, pc, 4);", i)
        src = src[:i] + """let Some(v) = crate::mrs(cpu, sysm) else { return fault(cpu, pc, op1, op2, 4); };
            cpu.regs.r[rd] = v;
            """ + src[j:]
        i = src.index("match sysm {", i)
        j = src.index("adv(cpu, pc, 4);", i)
        src = src[:i] + """if !crate::msr(cpu, sysm, v) { return fault(cpu, pc, op1, op2, 4); }
            """ + src[j:]
    if file == "mod.rs":
        # Validate the actual vector (including its Thumb bit) before any stacking.
        i = src.index("let vector = (16 + irq) as u32;")
        j = src.index("/// Perform an exception return", i)
        entry = src[i:j]
        entry = once(entry, "let vector = (16 + irq) as u32;", """
        let Some(handler) = crate::vector(self, mem, irq) else { return };
        let vector = (16 + irq) as u32;""")
        entry = once(entry, "let xpsr = self.regs.xpsr | 0x01000000;", """
        let xpsr = crate::debug_psr(self) | ((sp & 4) << 7);
        sp &= !7;""")
        entry = once(entry, "mem.write32(sp, self.regs.r[15]);", "mem.write32(sp, self.regs.r[15] & !1);")
        k = entry.index("self.regs.r[13] = sp;")
        entry = entry[:k] + """if was_psp {
            self.regs.psp = sp;
        } else {
            self.regs.r[13] = sp;
            self.regs.msp = sp;
        }
        """ + entry[entry.index("self.ipsr = vector;", k):]
        entry = entry[:entry.index("// Load handler PC")] + """sync_privilege(self, sys);
        self.regs.r[15] = handler;
    }

    """
        src = src[:i] + entry + src[j:]
        src = once(src, "let to_handler = exc == EXC_RETURN_HANDLER;", """
        if !crate::check_return(self, mem, exc, &self.exc_stack) { return false; }
        let to_handler = exc == EXC_RETURN_HANDLER;""")
        src = once(src, "sp = sp.wrapping_add(32);", "sp = sp.wrapping_add(32) + ((xpsr >> 7) & 4);")
        src = once(src, "self.regs.r[13] = sp;\n        if exc == EXC_RETURN_PSP {", """
        if exc == EXC_RETURN_PSP { self.regs.msp = self.regs.r[13]; }
        self.regs.r[13] = sp;
        if exc == EXC_RETURN_PSP {""")
        src = once(src, "let pc = self.regs.r[15] & !1;", """
            let pc = self.regs.r[15] & !1;
            if !crate::can_fetch(mem, pc) { crate::reject(2, pc); break; }""")
        src = once(src, "if n == 0 {", """
            if let Some(addr) = mem.bad.get() { crate::reject(3, addr); break; }
            if n == 0 {""")
    return src


def build(out=OUT, source=None, output="stm32f429.wasm"):
    if not ARCHIVE.is_file() or hashlib.sha256(ARCHIVE.read_bytes()).hexdigest() != SHA256:
        raise ValueError("prepare the pinned core.tgz from kernel/stm32f1/hal/sources.py")
    rustc = os.getenv("RUSTC") or shutil.which("rustc") or next(
        (LAB / "c3-core/rustup/toolchains").glob("stable-*/bin/rustc"))
    (out / "cpu").mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=out / "cpu") as directory, tarfile.open(ARCHIVE) as tar:
        stage = Path(directory)
        (stage / "cpu").mkdir()
        for entry in tar:
            name = entry.name.partition("/")[2]
            if name == "LICENSE":
                (stage / "STM32-LICENSE").write_bytes(tar.extractfile(entry).read())
            if name in ("src/cpu/mod.rs", "src/cpu/thumb.rs", "src/cpu/mem.rs", "src/cpu/regs.rs"):
                dest = stage / name[4:]
                dest.write_text(adapt(dest.name, tar.extractfile(entry).read().decode()))
        if source is None:
            shutil.copyfile(HERE / "cpu.rs", stage / "main.rs")
        else:
            (stage / "main.rs").write_text(source)
        variant = '--variants' in sys.argv
        if variant:
            subprocess.run(["patch", "--batch", "--fuzz=0", "main.rs", str(HERE / "density.patch")], cwd=stage, check=True)
        if variant:
            output = 'stm32f4-density.wasm'
        subprocess.run([rustc, *(['--cfg', 'variants'] if variant else []), "--edition=2021", "--target=wasm32-unknown-unknown", "--crate-type=cdylib",
                        "-Copt-level=3", "-Cpanic=abort", "-Cstrip=symbols",
                        "--remap-path-prefix", f"{stage}=src", "main.rs", "-o", output],
                       check=True, cwd=stage)
        for name in ("STM32-LICENSE", output):
            (stage / name).replace(out / name)
            print(hashlib.sha256((out / name).read_bytes()).hexdigest(), name)


if __name__ == "__main__":
    build()
