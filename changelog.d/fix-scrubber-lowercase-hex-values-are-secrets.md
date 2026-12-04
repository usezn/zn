### Fixed
- Both packages now redact a lower-case secret with an unknown prefix when it is assigned to a secret-named key, for
  example `MY_SERVICE_TOKEN=tok_` followed by 40 random lower-case letters and digits. Such a value has the shape of a
  snake_case name and was sometimes kept as code. A part with 16 or more hex characters, or 20 or more lower-case
  letters and digits with digits in three or more places, now reads as random. Names such as `get_user_by_id` are kept.
