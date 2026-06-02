use napi::bindgen_prelude::*;
use napi_derive::napi;

#[napi]
pub fn native_backend_name() -> &'static str {
    "rust"
}

#[napi]
pub fn execute_archive() -> Result<()> {
    Err(napi::Error::new(
        napi::Status::GenericFailure,
        "archive writing is not implemented yet",
    ))
}
