// cart-variation.js — shared shopping cart logic for the Double-Sided Epoxy site.
// Used by both index.html (Add to Cart buttons + nav badge) and
// checkout.html (cart review + checkout).
//
// Cart is stored in localStorage as a flat array of line items:
//   [{ sku, name, price, unit, image, qty, price_id, colour }, ...]
// "price" is stored as a string of the numeric dollar amount (e.g. "216.99").
// "price_id" is the Stripe price ID — every product on the site has one.
// "colour" is the 5-gallon kit colour, e.g. "White" (kits only).
//
// CHECKOUT WORKER — the deployed Cloudflare Worker that creates the Stripe
// Checkout Session (see checkout-worker.js). If it is unreachable, checkout
// falls back to the email order flow in checkout.html.
var CHECKOUT_WORKER_URL = "https://checkout-workerjs.imluoai.workers.dev/create-checkout-session";

// Live stock counts from the same Worker (dynamic inventory).
var INVENTORY_URL = "https://checkout-workerjs.imluoai.workers.dev/inventory";

(function (window) {
  var CART_KEY = "dsep_cart_v1";

  function getCart() {
    try {
      var raw = localStorage.getItem(CART_KEY);
      return raw ? JSON.parse(raw) : [];
    } catch (e) {
      return [];
    }
  }

  function saveCart(cart) {
    localStorage.setItem(CART_KEY, JSON.stringify(cart));
    updateCartBadge();
    window.dispatchEvent(new CustomEvent("cart:updated", { detail: cart }));
  }

  function addToCart(item) {
    // item: { sku, name, price, unit, image, price_id, colour }
    var cart = getCart();
    var existing = cart.find(function (c) { return c.sku === item.sku; });
    if (existing) {
      existing.qty += 1;
    } else {
      cart.push({
        sku: item.sku,
        name: item.name,
        price: item.price,
        unit: item.unit || "",
        image: item.image || "",
        price_id: item.price_id || "",
        colour: item.colour || "",
        qty: 1
      });
    }
    saveCart(cart);
  }

  function removeFromCart(sku) {
    var cart = getCart().filter(function (c) { return c.sku !== sku; });
    saveCart(cart);
  }

  function setQty(sku, qty) {
    qty = parseInt(qty, 10);
    var cart = getCart();
    var item = cart.find(function (c) { return c.sku === sku; });
    if (!item) return;
    if (!qty || qty < 1) {
      removeFromCart(sku);
      return;
    }
    item.qty = qty;
    saveCart(cart);
  }

  function clearCart() {
    saveCart([]);
  }

  function cartCount() {
    return getCart().reduce(function (sum, c) { return sum + c.qty; }, 0);
  }

  function cartTotal() {
    return getCart().reduce(function (sum, c) {
      return sum + (parseFloat(c.price) || 0) * c.qty;
    }, 0);
  }

  // SKUs of the 5-gallon Floor Paint Kit colours — the only products the
  // multi-kit discount applies to. (Every product has a price_id now, so
  // kit detection is by SKU, not by price_id.)
  var KIT_SKUS = ["D1DPB30", "D1CKQ-35", "D1CKQ-24", "D1CKQ-32", "D1DPB-V07", "D1DPB-V03", "D1DPB-V04", "D1DPB-V05", "D1DPB-V06"];

  function isKit(item) {
    return KIT_SKUS.indexOf(item.sku) !== -1;
  }

  // Number of 5-gallon Floor Paint Kit units in the cart.
  function kitCount() {
    return getCart().reduce(function (sum, c) {
      return sum + (isKit(c) ? c.qty : 0);
    }, 0);
  }

  // Discounted total for the kits alone: first kit $216.99, every
  // additional kit $199.63 (8% off). Other products stay full price and
  // are not included here.
  function kitDiscountedTotal() {
    var kits = kitCount();
    if (!kits) return 0;
    return 216.99 + (kits - 1) * 199.63;
  }

  function updateCartBadge() {
    var count = cartCount();
    document.querySelectorAll("[data-cart-count]").forEach(function (el) {
      el.textContent = count;
      el.setAttribute("data-empty", count > 0 ? "false" : "true");
    });
  }

  // Send the cart to the Checkout Worker and redirect the buyer to Stripe.
  // Returns a Promise: it never resolves on success (the page leaves for
  // Stripe), and rejects with an Error on any failure. The cart is never
  // cleared here — on failure the buyer keeps everything and can retry.
  function checkout() {
    var cart = getCart();
    if (!cart.length) {
      return Promise.reject(new Error("Your cart is empty."));
    }
    if (cart.some(function (c) { return !c.price_id; })) {
      return Promise.reject(new Error(
        "Some items in your cart aren't available for online checkout yet. " +
        "Please email us your order and we'll arrange payment."
      ));
    }
    if (!CHECKOUT_WORKER_URL || CHECKOUT_WORKER_URL.indexOf("YOUR-WORKER-URL") !== -1) {
      return Promise.reject(new Error("Online checkout isn't connected yet."));
    }
    var items = cart.map(function (c) {
      return { price_id: c.price_id, quantity: c.qty };
    });
    return fetch(CHECKOUT_WORKER_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ items: items })
    })
      .then(function (r) {
        return r.json().then(function (data) {
          return { status: r.status, data: data };
        });
      })
      .then(function (result) {
        var data = result.data;
        if (data && data.url) {
          window.location = data.url;
          return data.url;
        }
        var err = new Error((data && data.error) || "No checkout URL returned");
        if (result.status === 409 || (data && data.code === "insufficient_stock")) {
          err.code = "insufficient_stock";
          err.items = (data && data.items) || [];
        }
        throw err;
      });
  }


  // ---------- Dynamic inventory badges ----------
  // Fetch live counts and label each Add to Cart button: "In stock",
  // "Only X left" (1-10), or "Sold out" (button disabled). Colour pickers
  // change the button's data-sku, so a MutationObserver refreshes the
  // badge whenever the SKU changes. Fail open: if the fetch fails, buttons
  // stay enabled with no badge — never block a sale on a network hiccup.
  var stockCounts = null;

  function stockBadgeFor(btn) {
    var badge = btn.parentNode.querySelector(".stock-badge");
    if (!badge) {
      badge = document.createElement("span");
      badge.className = "stock-badge";
      btn.parentNode.insertBefore(badge, btn.nextSibling);
    }
    return badge;
  }

  function applyStockToButton(btn) {
    if (!stockCounts) return;
    var sku = btn.getAttribute("data-sku");
    if (!sku || !(sku in stockCounts)) return;
    var count = stockCounts[sku];
    var badge = stockBadgeFor(btn);
    badge.className = "stock-badge";
    if (count <= 0) {
      badge.textContent = "Sold out";
      badge.classList.add("stock-out");
      btn.disabled = true;
      btn.textContent = "Sold Out";
      btn.classList.add("sold-out");
    } else {
      btn.disabled = false;
      btn.classList.remove("sold-out");
      if (btn.textContent === "Sold Out") btn.textContent = "Add to Cart";
      if (count <= 10) {
        badge.textContent = "Only " + count + " left";
        badge.classList.add("stock-low");
      } else {
        badge.textContent = "In stock: " + count;
        badge.classList.add("stock-in");
      }
    }
  }

  function initInventoryBadges() {
    var buttons = document.querySelectorAll(".add-to-cart-btn[data-sku]");
    if (!buttons.length || typeof fetch !== "function") return;
    fetch(INVENTORY_URL, { cache: "no-store" })
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (counts) {
        if (!counts || typeof counts !== "object") return;
        stockCounts = counts;
        buttons.forEach(function (btn) {
          applyStockToButton(btn);
          new MutationObserver(function () { applyStockToButton(btn); })
            .observe(btn, { attributes: true, attributeFilter: ["data-sku"] });
        });
      })
      .catch(function () { /* fail open: no badges, buttons stay enabled */ });
  }

  // ---------- Checkout success ----------
  // Stripe returns buyers to /?checkout=success after payment: clear the
  // cart, thank them, and tidy the URL so a refresh doesn't repeat it.
  function handleCheckoutSuccess() {
    var params;
    try {
      params = new URLSearchParams(window.location.search);
    } catch (e) {
      return;
    }
    if (params.get("checkout") !== "success") return;
    clearCart();
    var banner = document.createElement("div");
    banner.className = "checkout-success-banner";
    banner.setAttribute("role", "status");
    banner.textContent =
      "Thank you! Your order is confirmed and payment received. " +
      "We'll pack it up and email you when it ships.";
    document.body.insertBefore(banner, document.body.firstChild);
    try {
      params.delete("checkout");
      var qs = params.toString();
      window.history.replaceState(
        null, "", window.location.pathname + (qs ? "?" + qs : "") + window.location.hash
      );
    } catch (e) { /* URL tidy-up is cosmetic only */ }
  }

  document.addEventListener("DOMContentLoaded", function () {
    updateCartBadge();
    handleCheckoutSuccess();
    initInventoryBadges();
  });

  window.DSEPCart = {
    getCart: getCart,
    addToCart: addToCart,
    removeFromCart: removeFromCart,
    setQty: setQty,
    clearCart: clearCart,
    cartCount: cartCount,
    cartTotal: cartTotal,
    isKit: isKit,
    kitCount: kitCount,
    kitDiscountedTotal: kitDiscountedTotal,
    checkout: checkout,
    updateCartBadge: updateCartBadge
  };
})(window);
