### Fixed
- The gateway stops at start-up when the audit database cannot be migrated or its key salt cannot be read, instead of continuing with a partly upgraded file.
- `ZN_KMS_REGION` (`kms.region`) is now used for the AWS KMS client. Before, the client used only the default AWS region settings.
