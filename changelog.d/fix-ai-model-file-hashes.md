### Fixed
- Experimental Rust gateway (not distributed): the neural model files can be pinned. With `fusion.file_sha256` set, `model.onnx` or `model_int8.onnx`, `tokenizer.json`, `config.json` and `head.json` are checked against their SHA-256 before they are used, and a file that differs or has no pin is refused, so a changed `head.json` cannot change a verdict. Without pins the files are used as found and a warning is logged.
- Experimental Rust gateway (not distributed): a `head.json` whose weights do not have the length of the model vectors is refused, and a missing `head.json` is logged.
