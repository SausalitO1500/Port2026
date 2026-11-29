(function () {
  /**
   * Selected Work column parallax.
   * This project has no GSAP/ScrollTrigger, so each column is a scroll-linked
   * translate3d updated on requestAnimationFrame. Nothing else on the page moves.
   *
   * speed: visual travel relative to native scroll inside the cruise
   *        (1.10 ≈ 110px of movement for every 100px scrolled).
   * max:   extra shift, in px, that the column eases into and then holds.
   *        Speeds above 1 move up. Speeds below 1 lag down by the same curve.
   *        Scrolling further does not pull the columns back together.
   */
  var CONFIG = {
    smoothing: 0.3,
    // Tighter follow on a short viewport so the columns stay tied to the finger.
    mobileSmoothing: 0.1,
    easeIn: 0.14,
    easeOut: 0.22,
    knee: 0.5,
    // Viewport lines for the active region. 0 = top, 1 = bottom.
    startLine: 1,
    endLine: 0.22,
    // Phone layout. Keep this aligned with the 480px block in css/home.css.
    mobileQuery: "(max-width: 480px)",
    desktop: [
      { speed: 1, max: 0 },
      { speed: 1.1, max: 80 },
      { speed: 1.05, max: 40 },
    ],
    // Two columns: ~5% speed difference, cap inside 24–32px.
    tablet: [
      { speed: 1, max: 0 },
      { speed: 1.05, max: 28 },
    ],
    // Left column tracks native scroll. Right column is 15% slower.
    // max is the hold, in px, after the difference eases in. Tune both here.
    mobile: [
      { speed: 1, max: 0 },
      { speed: 0.85, max: 60 },
    ],
  };

  var section = null;
  var track = null;
  var columns = [];
  var profiles = [];
  var current = [];
  var mode = "off";
  var motionMedia = null;
  var resizeObserver = null;
  var frame = 0;
  var running = false;
  var scrolling = false;
  var scrollIdleTimer = 0;
  var lastTime = 0;
  var reduced = false;
  var destroyed = false;
  var homeSlots = null;
  var arranged = "";
  var mobileMedia = null;

  function clamp01(value) {
    if (value < 0) return 0;
    if (value > 1) return 1;
    return value;
  }

  function clearMotion() {
    columns.forEach(function (column) {
      column.style.transform = "";
    });
  }

  function applyShift(column, shift) {
    if (Math.abs(shift) < 0.05) {
      if (column.style.transform) column.style.transform = "";
      return;
    }
    // Positive shift moves up (faster than scroll). Negative shift moves down.
    column.style.transform = "translate3d(0, " + (-shift).toFixed(2) + "px, 0)";
  }

  /**
   * Distance under a smoothstep fade-in, a cruise, and a smoothstep fade-out.
   * The integral only grows as scroll progress grows, so a downward scroll
   * never runs the stagger backwards.
   */
  function traveledEase(distance, span) {
    if (span <= 0 || distance <= 0) return 0;
    if (distance > span) distance = span;

    var easeInSpan = CONFIG.easeIn * span;
    var easeOutSpan = CONFIG.easeOut * span;
    if (easeInSpan + easeOutSpan > span) {
      var fit = span / (easeInSpan + easeOutSpan);
      easeInSpan *= fit;
      easeOutSpan *= fit;
    }

    var cruiseEnd = span - easeOutSpan;
    if (easeInSpan > 0 && distance < easeInSpan) {
      var u = distance / easeInSpan;
      return easeInSpan * (u * u * u - 0.5 * u * u * u * u);
    }

    var cruised = 0.5 * easeInSpan + (Math.min(distance, cruiseEnd) - easeInSpan);
    if (distance <= cruiseEnd || easeOutSpan <= 0) return cruised;

    var v = (distance - cruiseEnd) / easeOutSpan;
    var tail = 0.5 - Math.pow(1 - v, 3) + 0.5 * Math.pow(1 - v, 4);
    return cruised + easeOutSpan * tail;
  }

  function softCap(linear, max) {
    if (linear <= 0 || max <= 0) return 0;
    var linearUntil = max * CONFIG.knee;
    if (linear <= linearUntil) return linear;
    var room = max - linearUntil;
    if (room <= 0) return max;
    return linearUntil + room * (1 - Math.exp(-(linear - linearUntil) / room));
  }

  function captureSlots() {
    if (homeSlots) return;
    homeSlots = columns.map(function (column) {
      return {
        column: column,
        cards: Array.prototype.slice.call(column.children),
      };
    });
  }

  /**
   * Phone frame groups projects as two tracks.
   * The last project sits on the left. The right track is dropped 48px.
   * Desktop keeps the original three columns untouched.
   */
  function layoutColumns() {
    captureSlots();
    if (!homeSlots || homeSlots.length < 3) return;

    var next = mobileMedia && mobileMedia.matches ? "mobile" : "desktop";
    if (next === arranged) return;
    var previous = arranged;
    arranged = next;

    if (next === "mobile") {
      var byName = {};
      homeSlots.forEach(function (slot) {
        slot.cards.forEach(function (card) {
          var name = (card.className.match(/work-card--[\w-]+/) || [])[0];
          if (name) byName[name] = card;
        });
      });
      ["work-card--sm", "work-card--citi", "work-card--smb", "work-card--border"].forEach(function (name) {
        if (byName[name]) homeSlots[0].column.appendChild(byName[name]);
      });
      ["work-card--agent", "work-card--bofa"].forEach(function (name) {
        if (byName[name]) homeSlots[1].column.appendChild(byName[name]);
      });
      document.body.classList.add("home-gallery-mobile");
      return;
    }

    if (previous === "mobile") {
      homeSlots.forEach(function (slot) {
        slot.cards.forEach(function (card) {
          slot.column.appendChild(card);
        });
      });
      document.body.classList.remove("home-gallery-mobile");
    }
  }

  function syncReserve() {
    var reserve = 0;
    if (mode === "mobile" && track) {
      var maxDown = 0;
      var slow = null;
      var contentBottom = 0;
      columns.forEach(function (column, index) {
        var profile = profiles[index];
        if (!profile) return;
        var display = window.getComputedStyle(column).display;
        if (display === "none" || display === "contents") return;
        var bottom = column.offsetTop + column.offsetHeight;
        if (bottom > contentBottom) contentBottom = bottom;
        if (profile.speed < 1 && profile.max > maxDown) {
          maxDown = profile.max;
          slow = column;
        }
      });
      if (slow && maxDown) {
        var overflow = slow.offsetTop + slow.offsetHeight + maxDown - contentBottom;
        if (overflow > 1) reserve = Math.ceil(overflow);
      }
    }
    var next = reserve ? reserve + "px" : "";
    if (track && track.style.paddingBottom !== next) track.style.paddingBottom = next;
    columns.forEach(function (column, index) {
      var profile = profiles[index];
      var active = mode === "mobile" && profile && profile.max > 0 && profile.speed !== 1;
      var hint = active ? "transform" : "";
      if (column.style.willChange !== hint) column.style.willChange = hint;
    });
  }

  function refreshProfiles() {
    layoutColumns();
    mode = "off";
    profiles = columns.map(function () {
      return { speed: 1, max: 0 };
    });
    if (reduced) {
      syncReserve();
      return;
    }

    var placed = columns.filter(function (column) {
      var display = window.getComputedStyle(column).display;
      return display !== "contents" && display !== "none";
    });
    if (placed.length < 2) {
      syncReserve();
      return;
    }

    var rowTop = placed[0].offsetTop;
    var row = placed.filter(function (column) {
      return Math.abs(column.offsetTop - rowTop) <= 2;
    });

    var preset = null;
    var phone = !!(mobileMedia && mobileMedia.matches);
    if (phone && row.length >= 2) {
      mode = "mobile";
      preset = CONFIG.mobile;
    } else if (row.length >= 3) {
      mode = "desktop";
      preset = CONFIG.desktop;
    } else if (row.length === 2) {
      mode = "tablet";
      preset = CONFIG.tablet;
    }
    if (!preset) {
      syncReserve();
      return;
    }

    var sectionRect = section.getBoundingClientRect();
    var trackRect = track.getBoundingClientRect();
    var ceiling = Math.max(0, trackRect.top - sectionRect.top - 16);

    row.forEach(function (column, index) {
      if (index >= preset.length) return;
      var spec = preset[index];
      var max = spec.max;
      if (spec.speed > 1 && max > ceiling) max = ceiling;
      profiles[columns.indexOf(column)] = { speed: spec.speed, max: max };
    });
    syncReserve();
  }

  function readProgress() {
    var rect = track.getBoundingClientRect();
    var viewH = window.innerHeight || document.documentElement.clientHeight || 0;
    var span = CONFIG.startLine - CONFIG.endLine;
    if (span < 0.2) span = 0.2;
    var range = rect.height + span * viewH;
    if (range <= 1 || viewH <= 0) return { progress: 0, range: 0 };
    var traveled = CONFIG.startLine * viewH - rect.top;
    return { progress: clamp01(traveled / range), range: range };
  }

  function targetShift(profile, progress, range) {
    var rate = profile.speed - 1;
    if (rate === 0 || profile.max <= 0 || range <= 0 || progress <= 0) return 0;
    var magnitude = softCap(Math.abs(rate) * traveledEase(progress * range, range), profile.max);
    return rate > 0 ? magnitude : -magnitude;
  }

  function targetsNow() {
    if (mode === "off") {
      return columns.map(function () {
        return 0;
      });
    }
    var sample = readProgress();
    return profiles.map(function (profile) {
      return targetShift(profile, sample.progress, sample.range);
    });
  }

  function paint(shifts) {
    columns.forEach(function (column, index) {
      applyShift(column, shifts[index] || 0);
    });
  }

  function snap() {
    if (destroyed) return;
    try {
      refreshProfiles();
      current = targetsNow();
      paint(current);
    } catch (error) {
      destroy();
      return;
    }
    running = false;
    lastTime = 0;
    if (frame) {
      window.cancelAnimationFrame(frame);
      frame = 0;
    }
    if (section) section.setAttribute("data-work-parallax", mode);
  }

  function tick(now) {
    frame = 0;
    if (destroyed) return;

    if (!lastTime) lastTime = now;
    var dt = (now - lastTime) / 1000;
    lastTime = now;
    if (dt < 0) dt = 0;
    if (dt > 0.05) dt = 0.05;

    var targets;
    try {
      targets = targetsNow();
    } catch (error) {
      destroy();
      return;
    }

    var tau = mode === "mobile" ? CONFIG.mobileSmoothing : CONFIG.smoothing;
    var follow = 1 - Math.exp(-dt / tau);
    var settled = true;
    targets.forEach(function (target, index) {
      var value = current[index] || 0;
      var delta = target - value;
      if (Math.abs(delta) < 0.05) {
        value = target;
      } else {
        value += delta * follow;
        if (Math.abs(target - value) < 0.05) value = target;
        else settled = false;
      }
      current[index] = value;
    });

    paint(current);

    if (!settled || scrolling) {
      frame = window.requestAnimationFrame(tick);
      return;
    }

    running = false;
    lastTime = 0;
  }

  function requestTick() {
    if (destroyed || running) return;
    running = true;
    lastTime = 0;
    frame = window.requestAnimationFrame(tick);
  }

  function onScroll() {
    if (destroyed || mode === "off") return;
    scrolling = true;
    window.clearTimeout(scrollIdleTimer);
    scrollIdleTimer = window.setTimeout(function () {
      scrolling = false;
      requestTick();
    }, 140);
    requestTick();
  }

  function onResize() {
    if (destroyed) return;
    var previous = mode;
    try {
      refreshProfiles();
    } catch (error) {
      destroy();
      return;
    }
    if (section) section.setAttribute("data-work-parallax", mode);
    if (mode !== previous) snap();
    else requestTick();
  }

  function onMotionChange() {
    reduced = !!(motionMedia && motionMedia.matches);
    if (reduced) snap();
    else onResize();
  }

  function destroy() {
    if (destroyed) return;
    destroyed = true;
    running = false;
    scrolling = false;
    mode = "off";
    window.clearTimeout(scrollIdleTimer);
    if (frame) window.cancelAnimationFrame(frame);
    window.removeEventListener("scroll", onScroll);
    window.removeEventListener("resize", onResize);
    window.removeEventListener("load", snap);
    if (window.visualViewport) {
      window.visualViewport.removeEventListener("resize", onResize);
    }
    if (motionMedia) {
      if (motionMedia.removeEventListener) {
        motionMedia.removeEventListener("change", onMotionChange);
      } else if (motionMedia.removeListener) {
        motionMedia.removeListener(onMotionChange);
      }
    }
    if (mobileMedia) {
      if (mobileMedia.removeEventListener) {
        mobileMedia.removeEventListener("change", onResize);
      } else if (mobileMedia.removeListener) {
        mobileMedia.removeListener(onResize);
      }
    }
    if (resizeObserver) resizeObserver.disconnect();
    clearMotion();
    if (section) section.setAttribute("data-work-parallax", "off");
  }

  function init() {
    section = document.querySelector(".home-work");
    if (!section || !document.body.classList.contains("home")) return;

    track = section.querySelector(".home-work__cols");
    columns = track ? Array.prototype.slice.call(track.children) : [];
    columns = columns.filter(function (column) {
      return column.classList.contains("home-work__col");
    });
    if (!track || columns.length < 2) return;

    destroyed = false;
    current = columns.map(function () {
      return 0;
    });
    motionMedia = window.matchMedia("(prefers-reduced-motion: reduce)");
    reduced = motionMedia.matches;
    mobileMedia = window.matchMedia(CONFIG.mobileQuery);

    window.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("resize", onResize);
    window.addEventListener("load", snap);
    if (window.visualViewport) {
      window.visualViewport.addEventListener("resize", onResize);
    }
    if (motionMedia.addEventListener) {
      motionMedia.addEventListener("change", onMotionChange);
    } else if (motionMedia.addListener) {
      motionMedia.addListener(onMotionChange);
    }
    if (mobileMedia.addEventListener) {
      mobileMedia.addEventListener("change", onResize);
    } else if (mobileMedia.addListener) {
      mobileMedia.addListener(onResize);
    }

    if (window.ResizeObserver) {
      resizeObserver = new ResizeObserver(onResize);
      resizeObserver.observe(section);
    }

    if (document.fonts && document.fonts.ready) {
      document.fonts.ready.then(function () {
        if (!destroyed) snap();
      });
    }

    snap();
  }

  window.addEventListener("pagehide", destroy);
  window.addEventListener("pageshow", function (event) {
    if (event.persisted) init();
  });

  if (document.querySelector(".home-work")) init();
  else document.addEventListener("DOMContentLoaded", init);
})();
