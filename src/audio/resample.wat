;; The inner loop of the rate conversion (resample.ts), eight samples at a time. Its compiled form
;; is in resampleKernel.ts; after a change here, compile it again:
;;
;;   npx -p wabt wat2wasm src/audio/resample.wat -o /tmp/resample.wasm
;;   base64 < /tmp/resample.wasm | tr -d '\n'
;;
;; For each output sample: the input samples around it times the filter for its phase, summed.
(module
  (memory (export "memory") 1)
  (func (export "run")
    (param $in i32)        ;; the first input sample under the filter, for the first output
    (param $out i32)       ;; where the output goes
    (param $count i32)     ;; output samples to make
    (param $table i32)     ;; the filters, one after another
    (param $size i32)      ;; one filter's size in bytes: a multiple of 32
    (param $phases i32)
    (param $stepIn i32)    ;; each output is this many input bytes on, and
    (param $stepPhase i32) ;; this many phases
    (param $phase i32)     ;; the first output's phase
    (local $x i32) (local $t i32) (local $end i32) (local $stop i32)
    (local $a v128) (local $b v128)
    (local.set $stop (i32.add (local.get $out) (i32.shl (local.get $count) (i32.const 2))))
    (loop $sample
      (if (i32.lt_u (local.get $out) (local.get $stop))
        (then
          (local.set $x (local.get $in))
          (local.set $t (i32.add (local.get $table) (i32.mul (local.get $phase) (local.get $size))))
          (local.set $end (i32.add (local.get $t) (local.get $size)))
          (local.set $a (v128.const f32x4 0 0 0 0))
          (local.set $b (v128.const f32x4 0 0 0 0))
          (loop $tap
            (local.set $a (f32x4.add (local.get $a)
              (f32x4.mul (v128.load align=4 (local.get $x)) (v128.load align=4 (local.get $t)))))
            (local.set $b (f32x4.add (local.get $b)
              (f32x4.mul (v128.load offset=16 align=4 (local.get $x)) (v128.load offset=16 align=4 (local.get $t)))))
            (local.set $x (i32.add (local.get $x) (i32.const 32)))
            (br_if $tap (i32.lt_u (local.tee $t (i32.add (local.get $t) (i32.const 32))) (local.get $end))))
          (local.set $a (f32x4.add (local.get $a) (local.get $b)))
          (f32.store (local.get $out)
            (f32.add
              (f32.add (f32x4.extract_lane 0 (local.get $a)) (f32x4.extract_lane 1 (local.get $a)))
              (f32.add (f32x4.extract_lane 2 (local.get $a)) (f32x4.extract_lane 3 (local.get $a)))))
          (local.set $out (i32.add (local.get $out) (i32.const 4)))
          (local.set $in (i32.add (local.get $in) (local.get $stepIn)))
          (local.set $phase (i32.add (local.get $phase) (local.get $stepPhase)))
          (if (i32.ge_u (local.get $phase) (local.get $phases))
            (then
              (local.set $phase (i32.sub (local.get $phase) (local.get $phases)))
              (local.set $in (i32.add (local.get $in) (i32.const 4)))))
          (br $sample))))))
