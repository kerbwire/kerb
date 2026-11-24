; Mathematical model, not a proof of the JavaScript runtime, Decimal.js, RPC,
; ABI, route execution, or complete flows. Run with sh scripts/verify-money.sh.
; units.ts:82-90: for nonnegative raw amounts, BigInt division equals div by
; 10000; fee bps is an integer in [0,10000], slippage an integer in [0,10000).
; getQuote additionally restricts slippage to 1..500. Negative raw amounts are
; intentionally outside this model: JS BigInt division truncates toward zero.
; engine.ts:199-209: buy fee is taken from total input; minOut uses gross output.
; engine.ts:217-230: sell swaps total input; fee is taken from gross output and
; minOut uses the resulting net output. Quotes whose minOut is zero are refused.
; units.ts:49-65: conversion claims below are ONLY exact rational arithmetic, with
; positive scale = 10^decimals and multiplier 0.2 < m < 5. They do not establish
; Decimal.js's 50-significant-digit ROUND_DOWN intermediate arithmetic or that a
; Decimal.js round trip is exact. The floor premise models exact sharesToRaw.
; Every check has a 10 second timeout; the wrapper also imposes a 90 second cap.
(set-option :timeout 10000)
(declare-const a Int)
(declare-const b Int)
(declare-const f Int)
(declare-const g Int)
(declare-const s Int)
(declare-const t Int)
(define-fun fee ((x Int) (rate Int)) Int (div (* x rate) 10000))
(define-fun minimum ((x Int) (slip Int)) Int (div (* x (- 10000 slip)) 10000))

; Non-vacuity and independent known literal cases for both actual formulas.
(push)
(assert (and (= a 9999) (= f 10) (= b 1000000) (= s 50)
             (>= a 0) (>= b 0) (<= 0 f 10000) (<= 0 s 9999)
             (= (fee a f) 9) (= (minimum b s) 995000)))
(check-sat)
(pop)

; Fee is the mathematical floor, bounded by the amount, and conserves input.
(push)
(assert (and (>= a 0) (<= 0 f 10000)))
(assert (not (and (<= 0 (fee a f) a)
                  (<= (* 10000 (fee a f)) (* a f))
                  (< (* a f) (* 10000 (+ (fee a f) 1)))
                  (= (+ (fee a f) (- a (fee a f))) a))))
(check-sat)
(pop)

; Fee increases with amount and rate; after-fee input cannot decrease with amount.
(push)
(assert (and (<= 0 a b) (<= 0 f g 10000)))
(assert (not (and (<= (fee a f) (fee b f))
                  (<= (fee a f) (fee a g))
                  (<= (- a (fee a f)) (- b (fee b f))))))
(check-sat)
(pop)

; Slippage is the floor of the protected amount, never above expected output.
(push)
(assert (and (>= a 0) (<= 0 s 9999)))
(assert (not (and (<= 0 (minimum a s) a)
                  (<= (* 10000 (minimum a s)) (* a (- 10000 s)))
                  (< (* a (- 10000 s)) (* 10000 (+ (minimum a s) 1))))))
(check-sat)
(pop)

; More expected output cannot lower minOut; greater tolerance cannot raise it.
(push)
(assert (and (<= 0 a b) (<= 0 s t 9999)))
(assert (not (and (<= (minimum a s) (minimum b s))
                  (>= (minimum a s) (minimum a t)))))
(check-sat)
(pop)

; Buy input splits into fee + swap; sell gross splits into fee + net, and
; each side's minimum protects its own output (gross for buy, net for sell).
(push)
(assert (and (>= a 0) (>= b 0) (<= 0 f 10000) (<= 0 s 9999)))
(define-fun buy-swap () Int (- a (fee a f)))
(define-fun sell-net () Int (- b (fee b f)))
(assert (not (and (<= 0 buy-swap a) (= (+ buy-swap (fee a f)) a)
                  (<= 0 sell-net b) (= (+ sell-net (fee b f)) b)
                  (<= 0 (minimum b s) b)
                  (<= 0 (minimum sell-net s) sell-net))))
(check-sat)
(pop)

; Exact rational raw -> shares -> raw is the identity and is monotone. The
; equations avoid division by a symbolic scale; scale is strictly positive.
(declare-const scale Real)
(declare-const m Real)
(declare-const r Real)
(declare-const r2 Real)
(declare-const shares Real)
(declare-const shares2 Real)
(declare-const back Real)
(push)
(assert (and (> scale 0) (< (/ 1.0 5.0) m 5.0) (<= 0 r r2)
             (= (* shares scale) (* r m))
             (= (* shares2 scale) (* r2 m))
             (= (* back m) (* shares scale))))
(assert (not (and (= back r) (<= 0 shares shares2))))
(check-sat)
(pop)

; Exact rational sharesToRaw floors shares*scale/m. Its raw result never
; represents more than requested, while the next raw unit would exceed it.
; q is real here: these bounds hold for every floor result, including integers.
(declare-const q Real)
(declare-const requested Real)
(declare-const converted Real)
(declare-const next-converted Real)
(push)
(assert (and (> scale 0) (< (/ 1.0 5.0) m 5.0) (>= requested 0) (>= q 0)
             (<= (* q m) (* requested scale))
             (< (* requested scale) (* (+ q 1) m))
             (= (* converted scale) (* q m))
             (= (* next-converted scale) (* (+ q 1) m))))
(assert (not (and (<= 0 converted requested) (< requested next-converted))))
(check-sat)
(pop)
