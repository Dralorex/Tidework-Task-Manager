/** Country and region from the request, when the host provides them. */
export function regionFromRequestHeaders(headerList: Headers): {
  country: string;
  region: string;
} {
  const country = (
    headerList.get("x-vercel-ip-country") ||
    headerList.get("cf-ipcountry") ||
    ""
  )
    .trim()
    .toUpperCase();
  const region = (headerList.get("x-vercel-ip-country-region") || "")
    .trim()
    .toUpperCase();
  if (!/^[A-Z]{2}$/.test(country) || country === "XX") {
    return { country: "", region: "" };
  }
  return {
    country,
    region: /^[A-Z0-9]{1,3}$/.test(region) ? region : "",
  };
}
