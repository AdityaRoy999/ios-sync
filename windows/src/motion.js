const SPRING_PRESETS = {
  follow: { stiffness: 900, damping: 50 },
  settle: { stiffness: 280, damping: 22 },
  soft: { stiffness: 260, damping: 24 },
  lead: { stiffness: 620, damping: 36 },
  trail: { stiffness: 190, damping: 19 },
  pop: { stiffness: 520, damping: 16 },
  fade: { stiffness: 420, damping: 32 },
};

function createSpring(initial = 0, preset = "settle") {
  const cfg =
    typeof preset === "string"
      ? SPRING_PRESETS[preset] || SPRING_PRESETS.settle
      : preset;
  let x = initial;
  let v = 0;
  let target = initial;

  return {
    get value() {
      return x;
    },
    get velocity() {
      return v;
    },
    setTarget(next, overridePreset) {
      target = next;
      if (overridePreset) {
        const c =
          typeof overridePreset === "string"
            ? SPRING_PRESETS[overridePreset]
            : overridePreset;
        if (c) {
          cfg.stiffness = c.stiffness;
          cfg.damping = c.damping;
        }
      }
    },
    snap(next) {
      x = next;
      target = next;
      v = 0;
    },
    step(dt = 1 / 60) {
      const steps = Math.max(1, Math.ceil(dt / (1 / 120)));
      const h = dt / steps;
      for (let i = 0; i < steps; i++) {
        const force = -cfg.stiffness * (x - target) - cfg.damping * v;
        v += force * h;
        x += v * h;
      }
      return x;
    },
    isSettled(eps = 0.001) {
      return Math.abs(x - target) < eps && Math.abs(v) < eps;
    },
  };
}

// ---------------------------------------------------------------------------
