;; Test-only scalar/tag implementation of the organizer declaration's
;; divider and 32 mm minimum-opening rules. No recipe or geometry runs here.
(module
  (func (export "expand")
    (param $columns i32) (param $rows i32) (param $heightUnits i32) (param $wallMm f64)
    (param $dividers i32) (param $lip i32) (param $magnets i32) (result i32)
    (local $lost f64)
    (if (i32.and (i32.eq (local.get $columns) (i32.const 1)) (local.get $dividers))
      (then (return (i32.const 1))))
    (local.set $lost
      (f64.mul (f64.const 2) (f64.add (local.get $wallMm) (f64.convert_i32_u (local.get $lip)))))
    (if (f64.lt
          (f64.sub (f64.sub (f64.mul (f64.convert_i32_u (local.get $rows)) (f64.const 42))
                            (f64.const 0.5))
                   (local.get $lost))
          (f64.const 32))
      (then (return (i32.const 2))))
    (if (f64.lt
          (f64.sub (f64.sub (f64.mul (f64.convert_i32_u (local.get $columns)) (f64.const 42))
                            (f64.const 0.5))
                   (local.get $lost))
          (f64.const 32))
      (then (return (i32.const 3))))
    (i32.const 0)))
