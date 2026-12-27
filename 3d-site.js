(() => {
  const finePointer = window.matchMedia("(pointer: fine)");
  const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");

  if (!finePointer.matches || reducedMotion.matches) return;

  const tiltTargets = () => document.querySelectorAll(
    ".dish-card, .booking-card, .account-card, .checkout-card, .map-card"
  );

  const bindTilt = (card) => {
    if (card.dataset.tiltBound) return;
    card.dataset.tiltBound = "true";

    card.addEventListener("pointermove", (event) => {
      const bounds = card.getBoundingClientRect();
      const x = (event.clientX - bounds.left) / bounds.width - 0.5;
      const y = (event.clientY - bounds.top) / bounds.height - 0.5;
      const strength = card.classList.contains("dish-card") ? 3 : 4;
      card.style.transform = `rotateY(${x * strength}deg) rotateX(${y * -strength}deg) translateZ(6px)`;
    });

    card.addEventListener("pointerleave", () => {
      card.style.transform = "";
    });
  };

  tiltTargets().forEach(bindTilt);

  const observer = new MutationObserver(() => tiltTargets().forEach(bindTilt));
  observer.observe(document.body, { childList: true, subtree: true });

  const revealTargets = document.querySelectorAll(
    ".menu-title, .menu-controls, .dish-grid, .checkout-card, .account-layout, .booking"
  );

  revealTargets.forEach((element) => element.classList.add("reveal-3d"));

  if ("IntersectionObserver" in window) {
    const revealObserver = new IntersectionObserver((entries, revealEntryObserver) => {
      entries.forEach((entry) => {
        if (entry.isIntersecting) {
          entry.target.classList.add("is-visible");
          revealEntryObserver.unobserve(entry.target);
        }
      });
    }, { threshold: 0.08 });

    revealTargets.forEach((element) => revealObserver.observe(element));
  } else {
    revealTargets.forEach((element) => element.classList.add("is-visible"));
  }
})();
