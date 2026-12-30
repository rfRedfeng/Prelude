#[no_mangle]
pub extern "C" fn flash_image() -> usize {
    with(|m| {
        let Some(image) = m.flash_image() else { return 0 };
        BUF.with_borrow_mut(|b| {
            *b = image;
            b.len()
        })
    })
}
