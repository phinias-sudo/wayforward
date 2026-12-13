const menuToggle = document.querySelector(".menu-toggle");
const primaryNav = document.querySelector(".primary-nav");
const memberDialog = document.querySelector("#member-access");
const contactDialog = document.querySelector("#contact-dialog");
const signInForm = document.querySelector("#signin-form");
const joinForm = document.querySelector("#join-form");
const contactForm = document.querySelector("#contact-form");
const tabs = document.querySelectorAll(".dialog-tab");
const currentYear = document.querySelector("#current-year");
const constituencySelect = document.querySelector("#join-constituency");
const wardSelect = document.querySelector("#join-ward");
const membershipResult = document.querySelector("#membership-result");
const membershipQr = document.querySelector("#member-qr");
const memberCardName = document.querySelector("#member-card-name");
const memberCardNumber = document.querySelector("#member-card-number");
const memberCardLocation = document.querySelector("#member-card-location");
const printMembershipButton = document.querySelector("#print-membership");
const signInIdentityFields = document.querySelector("#signin-identity-fields");
const signInCodeStep = document.querySelector("#signin-code-step");
const signInCode = document.querySelector("#signin-code");
const signInSubmit = document.querySelector("#signin-submit");
const signInResend = document.querySelector("#signin-resend");
const joinCodeStep = document.querySelector("#join-code-step");
const joinCode = document.querySelector("#join-code");
const joinSubmit = document.querySelector("#join-submit");
const joinResend = document.querySelector("#join-resend");
const memberStatus = document.querySelector("#member-status");
const cardDisclaimer = document.querySelector("#card-disclaimer");
const signOutButton = document.querySelector("#signout-member");
const dialogTabs = document.querySelector(".dialog-tabs");
let signInChallengeId = null;
let registrationChallengeId = null;
let currentMember = null;

const meruWards = {
  Buuri: ["Kiirua/Naari", "Timau", "Kisima", "Kibirichia", "Ruiri/Rwarera"],
  "Central Imenti": ["Abothuguchi Central", "Abothuguchi West", "Kiagu", "Mwanganthia"],
  "Igembe Central": ["Kangeta", "Njia", "Igembe East", "Akirang'ondu", "Athiru Ruujine"],
  "Igembe North": ["Amwathi", "Naathu", "Antubetwe Kiongo", "Antuambui", "Ntunene"],
  "Igembe South": ["Akachiu", "Kanuni", "Kiegoi/Antubochiu", "Maua", "Athiru Gaiti"],
  "North Imenti": ["Municipality", "Ntima East", "Ntima West", "Nyaki East", "Nyaki West"],
  "South Imenti": ["Abogeta East", "Abogeta West", "Igoji East", "Igoji West", "Nkuene", "Mitunguu"],
  "Tigania East": ["Muthara", "Karama", "Kiguchwa", "Mikinduri", "Thangatha"],
  "Tigania West": ["Kianjai", "Nkomo", "Mbeu", "Akiithi", "Athwana"],
};

currentYear.textContent = new Date().getFullYear();

Object.keys(meruWards).sort((a, b) => a.localeCompare(b)).forEach((constituency) => {
  const option = document.createElement("option");
  option.value = constituency;
  option.textContent = constituency;
  constituencySelect.append(option);
});

const resetWardOptions = (placeholderText) => {
  wardSelect.replaceChildren();
  const option = document.createElement("option");
  option.value = "";
  option.textContent = placeholderText;
  wardSelect.append(option);
};

const populateWardOptions = () => {
  const selectedConstituency = constituencySelect.value;
  resetWardOptions(selectedConstituency ? "Choose your ward" : "Choose a constituency first");
  wardSelect.disabled = !selectedConstituency;
  (meruWards[selectedConstituency] || []).forEach((ward) => {
    const option = document.createElement("option");
    option.value = ward;
    option.textContent = ward;
    wardSelect.append(option);
  });
};

async function apiRequest(path, body) {
  const response = await fetch(path, {
    method: "POST",
    credentials: "same-origin",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || "The request could not be completed.");
  return result;
}

function showMembershipCard(member) {
  if (typeof window.QRCode !== "function") {
    throw new Error("The QR-code tool did not load. Check your internet connection and try again.");
  }
  currentMember = member;
  memberCardName.textContent = member.name;
  memberCardNumber.textContent = member.memberNumber;
  memberCardLocation.textContent = `${member.ward} Ward · ${member.constituency} Constituency, Meru`;
  memberStatus.textContent = member.status === "active" ? "ACTIVE MEMBER" : "MEMBERSHIP PENDING";
  cardDisclaimer.textContent = "Scan the QR code to check this membership's current status.";
  membershipQr.replaceChildren();
  membershipResult.classList.remove("is-hidden");
  new window.QRCode(membershipQr, {
    text: new URL(member.verificationPath, window.location.origin).href,
    width: 112,
    height: 112,
    colorDark: "#193d2e",
    colorLight: "#ffffff",
    correctLevel: window.QRCode.CorrectLevel.M,
  });
}

function showAccountCard(member) {
  showMembershipCard(member);
  signInForm.classList.add("is-hidden");
  joinForm.classList.add("is-hidden");
  dialogTabs.classList.add("is-hidden");
  signInForm.reset();
  joinForm.reset();
  signInChallengeId = null;
  registrationChallengeId = null;
  signOutButton.classList.remove("is-hidden");
  document.querySelector("#dialog-intro").textContent = "Your verified WayForward membership card.";
}

menuToggle.addEventListener("click", () => {
  const isExpanded = menuToggle.getAttribute("aria-expanded") === "true";
  menuToggle.setAttribute("aria-expanded", String(!isExpanded));
  primaryNav.classList.toggle("is-open", !isExpanded);
});

primaryNav.addEventListener("click", (event) => {
  if (event.target.closest("a")) {
    menuToggle.setAttribute("aria-expanded", "false");
    primaryNav.classList.remove("is-open");
  }
});

function showMemberTab(tabName) {
  const joining = tabName === "join";
  signInChallengeId = null;
  registrationChallengeId = null;
  signInForm.classList.toggle("is-hidden", joining);
  joinForm.classList.toggle("is-hidden", !joining);
  membershipResult.classList.add("is-hidden");
  signoutMemberState();
  signInIdentityFields.classList.remove("is-hidden");
  signInCodeStep.classList.add("is-hidden");
  signInCode.value = "";
  signInCode.required = false;
  signInCode.disabled = true;
  signInResend.disabled = false;
  signInSubmit.innerHTML = 'Send sign-in code <span aria-hidden="true">→</span>';
  joinCodeStep.classList.add("is-hidden");
  joinCode.value = "";
  joinCode.required = false;
  joinCode.disabled = true;
  joinResend.disabled = false;
  joinSubmit.innerHTML = 'Apply for membership <span aria-hidden="true">→</span>';
  joinForm.querySelectorAll("input:not(#join-code), select").forEach((input) => {
    input.disabled = false;
  });
  dialogTabs.classList.remove("is-hidden");
  tabs.forEach((tab) => {
    const active = tab.dataset.tab === (joining ? "join" : "signin");
    tab.classList.toggle("is-active", active);
    tab.setAttribute("aria-selected", String(active));
  });
  document.querySelector("#dialog-title").innerHTML = joining
    ? 'Join the <span>community.</span>'
    : 'Welcome <span>forward.</span>';
  document.querySelector("#dialog-intro").textContent = joining
    ? "Apply with your details and verify your email to activate your WayForward membership."
    : "Sign in with your registered name and email address or phone number. We send the one-time code to your registered email.";
  signInForm.querySelector(".form-status").textContent = "";
  joinForm.querySelector(".form-status").textContent = "";
  signInForm.querySelector(".form-status").classList.remove("is-success");
  joinForm.querySelector(".form-status").classList.remove("is-success");
}

function signoutMemberState() {
  signOutButton.classList.add("is-hidden");
  currentMember = null;
}

document.querySelectorAll("[data-open-auth]").forEach((trigger) => {
  trigger.addEventListener("click", async (event) => {
    event.preventDefault();
    const destination = trigger.dataset.openAuth;
    if (destination === "contact") {
      contactDialog.showModal();
      return;
    }
    showMemberTab(destination === "join" ? "join" : "signin");
    memberDialog.showModal();
    if (destination === "join") return;
    try {
      const response = await fetch("/api/members/me", { credentials: "same-origin" });
      if (response.ok) {
        const result = await response.json();
        showAccountCard(result.member);
      } else if (response.status !== 401) {
        throw new Error("Could not check the current member session.");
      }
    } catch (error) {
      showUnavailableMessage(signInForm, error.message || "Could not connect to the membership server.");
    }
  });
});

tabs.forEach((tab) => {
  tab.addEventListener("click", () => showMemberTab(tab.dataset.tab));
});

document.querySelectorAll(".dialog-close").forEach((button) => {
  button.addEventListener("click", () => button.closest("dialog").close());
});

memberDialog.addEventListener("close", () => {
  signInForm.reset();
  joinForm.reset();
  showMemberTab("signin");
});

function showUnavailableMessage(form, message) {
  form.querySelector(".form-status").textContent = message;
  form.querySelector(".form-status").classList.remove("is-success");
}

function showSuccessMessage(form, message) {
  form.querySelector(".form-status").textContent = message;
  form.querySelector(".form-status").classList.add("is-success");
}

signInForm.addEventListener("submit", (event) => {
  event.preventDefault();
  if (!signInChallengeId) {
    apiRequest("/api/auth/request-code", {
      name: signInForm.elements.name.value,
      identifier: signInForm.elements.identifier.value,
    }).then((result) => {
      signInChallengeId = result.challengeId;
      signInIdentityFields.classList.add("is-hidden");
      signInCodeStep.classList.remove("is-hidden");
      signInCode.disabled = false;
      signInCode.required = true;
      signInSubmit.innerHTML = 'Verify code <span aria-hidden="true">→</span>';
      showSuccessMessage(signInForm, result.message);
      signInCode.focus();
    }).catch((error) => {
      showUnavailableMessage(signInForm, error.message || "Could not request a verification code.");
    });
    return;
  }

  apiRequest("/api/auth/verify-code", {
    challengeId: signInChallengeId,
    code: signInCode.value.trim(),
  }).then((result) => {
    showAccountCard(result.member);
  }).catch((error) => {
    showUnavailableMessage(signInForm, error.message || "Could not verify the code.");
  });
});

signInResend.addEventListener("click", () => {
  apiRequest("/api/auth/request-code", {
    name: signInForm.elements.name.value,
    identifier: signInForm.elements.identifier.value,
  }).then((result) => {
    signInChallengeId = result.challengeId;
    signInCode.value = "";
    showSuccessMessage(signInForm, result.message);
  }).catch((error) => {
    showUnavailableMessage(signInForm, error.message || "Could not request another code.");
  });
});

joinForm.addEventListener("submit", (event) => {
  event.preventDefault();
  if (!registrationChallengeId) {
    const formData = new FormData(joinForm);
    const details = Object.fromEntries(formData.entries());
    apiRequest("/api/members/register", details).then((result) => {
      registrationChallengeId = result.challengeId;
      joinForm.querySelectorAll("input:not(#join-code), select").forEach((input) => {
        input.disabled = true;
      });
      joinCodeStep.classList.remove("is-hidden");
      joinCode.disabled = false;
      joinCode.required = true;
      joinSubmit.innerHTML = 'Verify email and activate <span aria-hidden="true">→</span>';
      showSuccessMessage(joinForm, result.message);
      joinCode.focus();
    }).catch((error) => {
      showUnavailableMessage(joinForm, error.message || "Could not submit the membership application.");
    });
    return;
  }

  apiRequest("/api/auth/verify-code", {
    challengeId: registrationChallengeId,
    code: joinCode.value.trim(),
  }).then((result) => {
    showAccountCard(result.member);
  }).catch((error) => {
    showUnavailableMessage(joinForm, error.message || "Could not verify the email code.");
  });
});

joinResend.addEventListener("click", () => {
  apiRequest("/api/auth/request-code", {
    name: joinForm.elements.name.value,
    identifier: joinForm.elements.email.value || joinForm.elements.phone.value,
  }).then((result) => {
    registrationChallengeId = result.challengeId;
    joinCode.value = "";
    showSuccessMessage(joinForm, result.message);
  }).catch((error) => {
    showUnavailableMessage(joinForm, error.message || "Could not request another code.");
  });
});

const clearJoinStatus = () => {
  joinForm.querySelector(".form-status").textContent = "";
  joinForm.querySelector(".form-status").classList.remove("is-success");
};

const joinFormControls = joinForm.querySelectorAll("input, select");
joinFormControls.forEach((control) => {
  control.addEventListener("input", clearJoinStatus);
  control.addEventListener("change", clearJoinStatus);
});
const onConstituencySelected = () => {
  populateWardOptions();
  clearJoinStatus();
};
constituencySelect.addEventListener("change", onConstituencySelected);

printMembershipButton.addEventListener("click", () => window.print());

signOutButton.addEventListener("click", () => {
  apiRequest("/api/auth/sign-out", {}).then(() => {
    showMemberTab("signin");
    showSuccessMessage(signInForm, "You have signed out.");
  }).catch((error) => {
    showUnavailableMessage(signInForm, error.message || "Could not sign out.");
  });
});

contactForm.addEventListener("submit", (event) => {
  event.preventDefault();
  showUnavailableMessage(
    contactForm,
    "The contact service is not connected yet. Your message was not sent or saved."
  );
});
