ENTRY(reset)
MEMORY {
  FLASH (rx) : ORIGIN = flash_start, LENGTH = flash_bytes
  RAM (rw) : ORIGIN = ram_start, LENGTH = ram_bytes
}
stack_top = ORIGIN(RAM) + LENGTH(RAM);
result = ORIGIN(RAM);
SECTIONS {
  .text : { KEEP(*(.vectors)) *(.text*) *(.rodata*) } > FLASH
  .data : { *(.data*) } > RAM AT> FLASH
  .bss : { *(.bss*) *(COMMON) } > RAM
  ASSERT(SIZEOF(.data) == 0 && SIZEOF(.bss) == 0, "probe has no C runtime")
}
