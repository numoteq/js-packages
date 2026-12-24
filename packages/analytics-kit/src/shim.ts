import { GATEWAY_PREFIX, SGTM_PREFIX } from "./paths.js";

/**
 * The shim prepended to `gtm.js`. It encodes every same-origin request under the sGTM or the
 * gateway prefix, through the channels gtm.js and gtag.js send with: `fetch`, `sendBeacon` and the
 * `src` of script and image elements. The service worker iframe under a prefix is never loaded, in
 * this window or any same-origin frame, so gtag sends from the page without a failed request.
 *
 * A hit gets a random token, a script one derived from its URL: a script URL that changes on every
 * page would never be found in the browser's cache.
 *
 * Tag Assistant's `/debug/` scripts go to Google directly, as they do without a proxy: the gateway
 * does not serve them, and only a direct request carries Google's own cookies. The container asks
 * for them only in a debugged page, never in a visitor's.
 *
 * The token encoding is a copy of `encodeToken` in `codec.ts`; the tests round-trip both.
 * `window` is the only free identifier, so tests can run the shim against a fake window.
 */
export function shimSource(encodedPrefix: string): string {
	return `"use strict";
	if (window.__analyticsShim) return;
	window.__analyticsShim = true;

	var PREFIXES = ${JSON.stringify([`${SGTM_PREFIX}/`, `${GATEWAY_PREFIX}/`])};
	var ENCODED = ${JSON.stringify(encodedPrefix)};
	var DEBUG = ${JSON.stringify(`${GATEWAY_PREFIX}/debug/`)};
	var DEBUG_HOST = "https://www.googletagmanager.com/debug/";

	function ours(value) {
		try {
			// Script URLs arrive as TrustedScriptURL where Trusted Types exist; they stringify to the URL.
			var url = new window.URL(String(value), window.location.href);
			if (url.origin !== window.location.origin) return null;
			for (var index = 0; index < PREFIXES.length; index += 1) {
				if (url.pathname.indexOf(PREFIXES[index]) === 0) return url;
			}
			return null;
		} catch (error) {
			return null;
		}
	}

	function randomSalt() {
		return String.fromCharCode.apply(null, window.crypto.getRandomValues(new Uint8Array(4)));
	}

	// FNV-1a, 32 bits.
	function saltOf(plain) {
		var hash = 0x811c9dc5;
		for (var index = 0; index < plain.length; index += 1) {
			hash = Math.imul(hash ^ plain.charCodeAt(index), 0x01000193);
		}
		return String.fromCharCode(hash >>> 24, (hash >>> 16) & 255, (hash >>> 8) & 255, hash & 255);
	}

	function rewrite(value, isScript) {
		var url = ours(value);
		if (!url) return value;
		var plain = url.pathname + url.search;
		if (plain.indexOf(DEBUG) === 0) return DEBUG_HOST + plain.slice(DEBUG.length);
		var salt = isScript ? saltOf(plain) : randomSalt();
		var token = salt;
		for (var index = 0; index < plain.length; index += 1) {
			token += String.fromCharCode(plain.charCodeAt(index) ^ salt.charCodeAt(index % 4));
		}
		return url.origin + ENCODED + window.btoa(token).replace(/\\+/g, "-").replace(/\\//g, "_").replace(/=+$/, "");
	}

	var nativeFetch = window.fetch;
	if (typeof nativeFetch === "function") {
		window.fetch = function (input, init) {
			var target = typeof input === "string" || input instanceof window.URL ? rewrite(input) : input;
			return nativeFetch.call(this, target, init);
		};
	}

	var navigator = window.navigator;
	if (navigator && typeof navigator.sendBeacon === "function") {
		var nativeSendBeacon = navigator.sendBeacon;
		navigator.sendBeacon = function (url, data) {
			return nativeSendBeacon.call(navigator, rewrite(url), data);
		};
	}

	function hookSrc(element, set) {
		var prototype = element && element.prototype;
		var descriptor = prototype && Object.getOwnPropertyDescriptor(prototype, "src");
		if (!descriptor || !descriptor.get || !descriptor.set) return;
		Object.defineProperty(prototype, "src", {
			configurable: true,
			enumerable: descriptor.enumerable,
			get: descriptor.get,
			set: function (value) {
				set(descriptor.set, this, value);
			},
		});
	}

	function setEncoded(nativeSet, element, value, isScript) {
		try {
			nativeSet.call(element, rewrite(value, isScript));
		} catch (error) {
			// A Trusted Types policy rejects the plain string; fall back to the original value.
			nativeSet.call(element, value);
		}
	}

	function skipOurs(nativeSet, element, value) {
		if (!ours(value)) nativeSet.call(element, value);
	}

	// gtag creates the service worker iframe inside an empty same-origin iframe, whose own
	// HTMLIFrameElement this window's hook does not cover, so every frame it reaches is hooked too.
	function hookFrames(realm) {
		if (realm.__analyticsFrames) return;
		realm.__analyticsFrames = true;
		var prototype = realm.HTMLIFrameElement && realm.HTMLIFrameElement.prototype;
		if (!prototype) return;
		hookSrc(realm.HTMLIFrameElement, skipOurs);
		["contentWindow", "contentDocument"].forEach(function (name) {
			var descriptor = Object.getOwnPropertyDescriptor(prototype, name);
			if (!descriptor || !descriptor.get) return;
			Object.defineProperty(prototype, name, {
				configurable: true,
				enumerable: descriptor.enumerable,
				get: function () {
					var value = descriptor.get.call(this);
					try {
						var child = name === "contentWindow" ? value : value && value.defaultView;
						if (child) hookFrames(child);
					} catch (error) {
						// A cross-origin frame cannot be touched and never loads our iframe.
					}
					return value;
				},
			});
		});
	}

	hookSrc(window.HTMLScriptElement, function (nativeSet, element, value) {
		setEncoded(nativeSet, element, value, true);
	});
	hookSrc(window.HTMLImageElement, setEncoded);
	hookFrames(window);`;
}

/** The shim as served: an IIFE that guards itself with a window flag. */
export function renderShim(encodedPrefix: string): string {
	return `(function (window) {\n${shimSource(encodedPrefix)}\n})(window);\n`;
}
