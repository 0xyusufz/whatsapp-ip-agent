export function getLoginErrorMessage(
  status: number | undefined,
  isNetworkError = false
): string {
  if (status === 401) {
    return 'Invalid username or password. Please try again.';
  }
  if (status === 429) {
    return 'Too many login attempts. Please try again in 15 minutes.';
  }
  if (status === undefined && isNetworkError) {
    return "Unable to connect right now. Check your connection and try again.";
  }
  if (status !== undefined && status >= 500) {
    return "Sign-in is temporarily unavailable. Please try again shortly.";
  }
  return "We couldn't complete the sign-in request. Please refresh and try again.";
}
