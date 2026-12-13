const indicator = document.querySelector("#verify-indicator");
const title = document.querySelector("#verify-title");
const details = document.querySelector("#verify-details");
const memberNumber = document.querySelector("#verify-number");
const constituency = document.querySelector("#verify-constituency");
const ward = document.querySelector("#verify-ward");
const message = document.querySelector("#verify-message");

const token = new URLSearchParams(window.location.search).get("token");

if (!token || !/^[A-Za-z0-9_-]{40,50}$/.test(token)) {
  indicator.textContent = "MEMBERSHIP NOT VERIFIED";
  title.textContent = "Invalid verification link";
  message.textContent = "Check that you scanned a current WayForward membership QR code.";
} else {
  fetch(`/api/members/verify/${encodeURIComponent(token)}`, { cache: "no-store" })
    .then(async (response) => {
      const result = await response.json();
      if (!response.ok || !result.valid) throw new Error("This membership is not active or could not be found.");
      indicator.textContent = "✓ ACTIVE MEMBER";
      title.textContent = result.name;
      memberNumber.textContent = result.memberNumber;
      constituency.textContent = result.constituency;
      ward.textContent = result.ward;
      details.classList.remove("is-hidden");
      message.textContent = "This WayForward membership is active.";
    })
    .catch((error) => {
      indicator.textContent = "MEMBERSHIP NOT VERIFIED";
      title.textContent = "Membership not found";
      message.textContent = error.message || "Could not check the membership. Try again when online.";
    });
}
