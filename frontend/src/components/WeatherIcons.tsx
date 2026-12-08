import "../assets/qweather-icons/qweather-icons.css";

// QWeather Icons font: icon artwork is CC BY 4.0; attribution is in the asset directory.
export function WeatherIcon({ code }: { code?: string }) {
  if (!code) return null;
  return <i className={`qi-${code} weather-card-glyph`} aria-hidden="true" title="QWeather Icons · CC BY 4.0" />;
}
