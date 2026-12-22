fn main() {
    winresource::WindowsResource::new()
        .set_icon("luma.ico")
        .compile()
        .unwrap();
}
