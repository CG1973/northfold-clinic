# Surokkha Smart Appointment Booking — Security Specification

## 1. Data Invariants

1. **Zero Public PII Exposure**: `appointments` is strictly private. Unauthenticated patients can neither `get` nor `list` `appointments`. Only the verified clinic administrator (`isAdmin()`) can read or update patient records.
2. **Exact-Hash Booking Lookup**: Public verification uses `booking_lookups/{sha256(confirmationId:phone10)}` with `allow list: if false`. Raw phone numbers are never stored in `booking_lookups`.
3. **Unconfigured Capacity Lock**: A `daily_slots` document can never be created or incremented if its parent `schedules/{sessionId}` has `isEnabled != true` or `maxCapacity <= 0`.
4. **Monotonic Serial Allocation**: On every booking (`create`), `lastSerial` increments by exactly `+1` and `bookedCount` increments by exactly `+1`, bounded by `bookedCount <= maxCapacity`. Cancelled bookings never decrement or reuse `lastSerial`.
5. **Duplicate Mobile Lock**: `booking_locks/{sha256(lock:doctorId:sessionId:date:phone10)}` allows `create` only (never `update` or `delete`). A duplicate request atomically fails the entire transaction.
6. **Atomic Sibling Writes**: Creating an `appointments` document requires `getAfter()` on `daily_slots` matching `serialNumber`, `getAfter()` on `booking_lookups`, and `existsAfter()` on `booking_locks`.
7. **Holiday Gate**: Creating or incrementing a `daily_slots` document is blocked when a clinic holiday (`{date}__clinic`) or doctor holiday (`{date}__{doctorId}`) exists.
8. **Immutable Audit Logs**: `audit_logs` permits `create` by `isAdmin()` only, and forbids all `update` and `delete` operations.

## 2. The "Dirty Dozen" Attack Payloads (All Must Fail with PERMISSION_DENIED)

1. **Public PII Scrape**: `list /appointments` as unauthenticated user -> DENIED.
2. **Cross-Patient Lookup Enum**: `list /booking_lookups` as unauthenticated user -> DENIED.
3. **Forged Capacity Creation**: `create /daily_slots/d1__s1__2026-12-28` with `maxCapacity: 500` when `schedules/s1.maxCapacity == 20` -> DENIED.
4. **Capacity Overflow**: `update /daily_slots/d1__s1__2026-12-28` when `bookedCount == 20, maxCapacity == 20` to `bookedCount: 21` -> DENIED.
5. **Serial Reuse / Decrement**: `update /daily_slots/d1__s1__2026-12-28` setting `lastSerial: 1` when existing is `10` -> DENIED.
6. **Duplicate Phone Booking**: `create /booking_locks/{existingHash}` -> DENIED (no overwrite/update permitted).
7. **Orphan Appointment (No Slot Increment)**: `create /appointments/{id}` without atomically incrementing `daily_slots` -> DENIED (`getAfter` mismatch).
8. **Walk-In Source Spoofing**: Public `create /appointments/{id}` with `bookingSource: "walk-in"` -> DENIED (`isAdmin()` required).
9. **Shadow Field Injection**: Public `create /appointments/{id}` with extra field `isAdminApproved: true` -> DENIED (`hasOnly` check).
10. **Unverified Admin Email Spoof**: Request with `email: "chayan.sg@gmail.com"` and `email_verified: false` -> DENIED.
11. **Holiday Booking Bypass**: Booking on a date where `holidays/{date}__clinic` exists -> DENIED.
12. **Audit Log Tampering**: `delete` or `update` on `/audit_logs/{logId}` even by admin -> DENIED.
