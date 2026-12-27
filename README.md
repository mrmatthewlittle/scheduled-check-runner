# Scheduled check runner

A generic scheduled HTTP checker. Targets and the encryption key are supplied through repository Actions secrets. Snapshots are compressed and authenticated with AES-256-GCM before upload. Two release assets alternate so a previous snapshot remains available during updates. No target data is written to the repository or logs.
