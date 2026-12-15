pub fn hello() -> &'static str { "hello" }

#[cfg(test)]
mod tests {
    #[test]
    fn it_works() { assert_eq!(super::hello(), "hello"); }
}
