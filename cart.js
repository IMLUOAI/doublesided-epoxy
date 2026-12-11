// cart-variation.js — shared shopping cart logic for the Double-Sided Epoxy site.
// Used by both index.html (Add to Cart buttons + nav badge) and
// checkout.html (cart review + checkout).
//
// Cart is stored in localStorage as a flat array of line items:
//   [{ sku, name, price, unit, image, qty, price_id, colour }, ...]
// "price" is stored as a string of the numeric dollar amount (e.g. "216.99").
// "price_id" is the Stripe price ID, present only for the 5-gallon
// Floor Paint Kit colours (the only products buyable through Stripe so far).
// "colour" is the kit colour, e.g. "White".
//
// CHECKOUT WORKER — fill this in once the Worker is created (see
// checkout-worker.js for the deploy steps). Until then, checkout falls back
// to the email order flow in checkout.html.
//   Example: "https://dsep-checkout.<your-subdomain>.workers.dev/create-checkout-session"
var CHECKOUT_WORKER_URL = "https://checkout-workerjs.imluoai.workers.dev/create-checkout-session";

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

  // Number of Floor Paint Kit units in the cart (the only Stripe-buyable items).
  function kitCount() {
    return getCart().reduce(function (sum, c) {
      return sum + (c.price_id ? c.qty : 0);
    }, 0);
  }

  // Discounted cart total for Floor Paint Kits: first kit $216.99, every
  // additional kit $199.63 (8% off). Non-kit items are charged at list price
  // and are NOT included here — checkout() refuses a mixed cart.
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
      .then(function (r) { return r.json(); })
      .then(function (data) {
        if (data && data.url) {
          window.location = data.url;
          return data.url;
        }
        throw new Error((data && data.error) || "No checkout URL returned");
      });
  }

  document.addEventListener("DOMContentLoaded", updateCartBadge);

  window.DSEPCart = {
    getCart: getCart,
    addToCart: addToCart,
    removeFromCart: removeFromCart,
    setQty: setQty,
    clearCart: clearCart,
    cartCount: cartCount,
    cartTotal: cartTotal,
    kitCount: kitCount,
    kitDiscountedTotal: kitDiscountedTotal,
    checkout: checkout,
    updateCartBadge: updateCartBadge
  };
})(window);
