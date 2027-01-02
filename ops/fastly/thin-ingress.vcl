# Thin Fastly VCL ingress template for #1947 Phase 4 dual-ingress architecture.
# Design rule: Fastly stays strictly thin (header auth + geo/network signal forwarding + Host preservation).
# All routing, attribution, caching, and business rules remain in the Cloudflare Worker origin.

sub vcl_recv {
  #FASTLY recv

  # Guard against Fastly Shielding overwriting original edge client signals.
  if (fastly.ff.visits_this_service == 0) {
    # Preserve original visitor host for Worker allowlist verification (FASTLY_ALLOWED_HOSTS).
    set req.http.X-Forwarded-Host = req.http.Host;

    # Strip any client-supplied X-Edge-* headers before injecting authoritative Fastly signals.
    unset req.http.X-Edge-Auth;
    unset req.http.X-Edge-Client-IP;
    unset req.http.X-Edge-Country;
    unset req.http.X-Edge-Region;
    unset req.http.X-Edge-City;
    unset req.http.X-Edge-ASN;
    unset req.http.X-Edge-AS-Org;
    unset req.http.X-Edge-Pop;
    unset req.http.X-Edge-TLS-Version;
    unset req.http.X-Edge-HTTP-Proto;
    unset req.http.X-Edge-Proxy-Type;

    # Inject edge authentication token from Fastly Edge Dictionary (`edge_secrets:auth_current`).
    set req.http.X-Edge-Auth = table.lookup(edge_secrets, "auth_current", "");

    # Forward normalized network & geo signals.
    set req.http.X-Edge-Client-IP = client.ip;
    set req.http.X-Edge-Country = client.geo.country_code;
    set req.http.X-Edge-Region = client.geo.region;
    set req.http.X-Edge-City = client.geo.city;
    set req.http.X-Edge-ASN = client.as.number;
    set req.http.X-Edge-AS-Org = client.as.name;
    set req.http.X-Edge-Pop = server.datacenter;
    set req.http.X-Edge-TLS-Version = tls.client.protocol;
    set req.http.X-Edge-HTTP-Proto = req.protocol;
    set req.http.X-Edge-Proxy-Type = client.geo.proxy_type;
  }

  # Click & postback paths must pass through to origin without Fastly response caching.
  if (req.url.path ~ "^/(c|cta|api/postback|t/e)(/|$)") {
    return(pass);
  }
}

sub vcl_deliver {
  #FASTLY deliver
  set resp.http.X-Ingress-Pop = server.datacenter;
  return(deliver);
}
