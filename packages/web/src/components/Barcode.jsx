import { bars } from '../lib/code128';

// Code 128 barcode as SVG. Scales to its box; crisp edges keep bars sharp on
// thermal label printers.
export default function Barcode({ value, height = 40, className }) {
    const { bars: list, width } = bars(value);
    return (
        <svg
            className={className}
            viewBox={`0 0 ${width} ${height}`}
            preserveAspectRatio="none"
            shapeRendering="crispEdges"
            role="img"
            aria-label={`Barcode ${value}`}
        >
            <rect width={width} height={height} fill="#fff" />
            {list.map((b) => (
                <rect key={b.x} x={b.x} width={b.w} height={height} fill="#000" />
            ))}
        </svg>
    );
}
