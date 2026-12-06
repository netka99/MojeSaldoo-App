from django.db import migrations, models


class Migration(migrations.Migration):

    dependencies = [
        ("users", "0040_workflow_order_dates_enabled"),
    ]

    operations = [
        migrations.AddField(
            model_name="companyworkflowsettings",
            name="wz_print_copies",
            field=models.PositiveSmallIntegerField(
                default=1,
                choices=[(1, "1 WZ na stronie A4"), (2, "2 WZ na stronie A4 (A5 poziomy)"), (4, "4 WZ na stronie A4 (mini)")],
                help_text="How many WZ copies to print per A4 page.",
            ),
        ),
        migrations.AddField(
            model_name="companyworkflowsettings",
            name="wz_print_show_prices",
            field=models.BooleanField(
                default=False,
                help_text="If True, include unit prices and totals on the WZ printout.",
            ),
        ),
        migrations.AddField(
            model_name="companyworkflowsettings",
            name="wz_print_show_returns",
            field=models.BooleanField(
                default=True,
                help_text="If True, include the returns/packaging confirmation table on the WZ printout.",
            ),
        ),
    ]
