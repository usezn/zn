### Security
- The SBOM tool that writes the CycloneDX file of the npm release moves its transitive `tar` dependency to 7.5.24, which contains the fixes for the tar advisories. zn-gate itself does not ship tar.
