fn main() {
    println!("cargo:rerun-if-changed=../../package/icon.ico");
    println!("cargo:rerun-if-changed=../../ui/dist");
    #[cfg(windows)]
    winresource::WindowsResource::new()
        .set_icon("../../package/icon.ico")
        .set("ProductName", "Anonymously")
        .set("FileDescription", "Anonymously")
        .compile()
        .expect("the icon could not be added");
}
