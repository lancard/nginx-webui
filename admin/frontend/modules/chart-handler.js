import {
    Chart,
    LineController,
    LineElement,
    PointElement,
    LinearScale,
    Tooltip,
    CategoryScale,
    Filler,
} from 'chart.js';

Chart.register(
    LineController,
    LineElement,
    PointElement,
    LinearScale,
    Tooltip,
    CategoryScale,
    Filler,
);

const maxPoints = 60; // 5 minutes (updated every 5 seconds)

export class ChartHandler {
    constructor(domElement, { max, integer } = {}) {
        this.chart = new Chart(domElement, {
            type: 'line',
            data: {
                labels: [],
                datasets: [{
                    data: [],
                    borderWidth: 2,
                    cubicInterpolationMode: 'monotone',
                    fill: true,
                    pointRadius: 0,
                    pointHoverRadius: 4,
                    pointHitRadius: 10,
                }],
            },
            options: {
                maintainAspectRatio: false,
                animation: false,
                interaction: { mode: 'index', intersect: false },
                scales: {
                    x: {
                        grid: { display: false },
                        ticks: { maxTicksLimit: 4, maxRotation: 0 }
                    },
                    y: {
                        beginAtZero: true,
                        max,
                        suggestedMax: 1,
                        border: { display: false },
                        ticks: { maxTicksLimit: 5, precision: integer ? 0 : undefined }
                    }
                },
                plugins: {
                    tooltip: { displayColors: false }
                }
            }
        });
    }

    // colors follow the selected daisyui theme
    applyTheme() {
        const style = getComputedStyle(document.documentElement);
        const primary = style.getPropertyValue('--color-primary').trim();
        const text = style.getPropertyValue('--color-base-content').trim();
        const { data, options } = this.chart;

        Object.assign(data.datasets[0], {
            borderColor: primary,
            backgroundColor: `color-mix(in oklab, ${primary} 12%, transparent)`,
            pointHoverBackgroundColor: primary,
        });

        const mutedText = `color-mix(in oklab, ${text} 65%, transparent)`;
        options.scales.x.ticks.color = mutedText;
        options.scales.y.ticks.color = mutedText;
        options.scales.y.grid = { color: `color-mix(in oklab, ${text} 10%, transparent)` };
    }

    addChartData(label, value) {
        const { labels, datasets } = this.chart.data;
        labels.push(label);
        datasets[0].data.push(value);

        if (labels.length > maxPoints) {
            labels.shift();
            datasets[0].data.shift();
        }

        this.applyTheme();
        this.chart.update();
    }
}
