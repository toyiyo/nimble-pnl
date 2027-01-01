# Plan: trade notices in the ledger, and a better request for shift alerts

Design: [2027-01-01-trade-notice-ledger-and-shift-alerts-design.md](../specs/2027-01-01-trade-notice-ledger-and-shift-alerts-design.md)

| # | Task | Files | Test |
|---|------|-------|------|
| 1 | Share the 30-day dismissal and the install check | `src/lib/promptDismissal.ts`, `src/lib/installState.ts` | `tests/unit/installPrompts.test.tsx` |
| 2 | Show the Home Screen steps on the iPhone crew pages | `src/components/InstallBanner.tsx`, `src/components/IosInstallSteps.tsx` | `tests/unit/installPrompts.test.tsx` |
| 3 | Read the saved row, and give a clear state to the page | `src/hooks/useWebPushSubscription.ts` | `tests/unit/useWebPushSubscription.test.ts` |
| 4 | Show the request on Schedule and Shift Marketplace | `src/pages/EmployeeSchedule.tsx`, `src/pages/AvailableShiftsPage.tsx` | `tests/e2e/shift-alerts-prompt.spec.ts` |
| 5 | Add the on/off control to the More page | `src/components/employee/ShiftAlertsSetting.tsx`, `src/pages/EmployeeMore.tsx` | `tests/unit/ShiftAlertsSetting.test.tsx` |
| 6 | Claim, send, and mark each approval notice | `supabase/functions/_shared/tradeApprovalNotice.ts`, `supabase/functions/send-shift-trade-notification/index.ts` | `tests/unit/tradeApprovalNotice.test.ts`, `supabase/tests/trade_approval_notice_ledger.test.sql` |

Tasks 3 to 5 need task 1. Task 6 has no dependency.

The native app is out of scope. Phone alerts use the Home Screen shortcut.
