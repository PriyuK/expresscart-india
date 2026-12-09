import { Redirect } from 'expo-router';

/** Unknown staff addresses go to the staff home (which sends signed-out people to sign in). */
export default function NotFound() {
  return <Redirect href="/" />;
}
